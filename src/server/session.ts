// Server-side sessions. The PVE ticket and PVE CSRF token are kept in memory only, encrypted with
// AES-256-GCM under a key that exists only in the user's cookie. The server holds the ciphertext,
// the browser holds the key: neither half alone is a usable PVE ticket. The cookie is HttpOnly,
// SameSite=Strict and (behind https) Secure with the __Host- prefix.

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Secret {
    ticket: string;
    pveCsrf: string;
}

export interface SessionMeta {
    kind: 'session' | 'tfa';
    userid: string;
    createdAt: number;
    lastSeen: number;
    ticketIssuedAt: number;
    /** CSRF token the web app sends back in X-CSRF-Token on every write. */
    csrf: string;
    /** Failed second-factor attempts (kind 'tfa' only). */
    attempts: number;
}

interface Entry {
    meta: SessionMeta;
    iv: Buffer;
    data: Buffer;
    tag: Buffer;
}

export interface OpenSession {
    id: string;
    meta: SessionMeta;
    secret: Secret;
    key: Buffer;
}

const b64 = (buf: Buffer) => buf.toString('base64url');
const ID_BYTES = 18;
const KEY_BYTES = 32;

export function seal(key: Buffer, id: string, secret: Secret): { iv: Buffer; data: Buffer; tag: Buffer } {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()]);
    return { iv, data, tag: cipher.getAuthTag() };
}

export function unseal(key: Buffer, id: string, sealed: { iv: Buffer; data: Buffer; tag: Buffer }): Secret | null {
    try {
        const decipher = createDecipheriv('aes-256-gcm', key, sealed.iv);
        decipher.setAAD(Buffer.from(id));
        decipher.setAuthTag(sealed.tag);
        const plain = Buffer.concat([decipher.update(sealed.data), decipher.final()]).toString('utf8');
        const parsed: unknown = JSON.parse(plain);
        if (
            typeof parsed === 'object' &&
            parsed !== null &&
            typeof (parsed as Secret).ticket === 'string' &&
            typeof (parsed as Secret).pveCsrf === 'string'
        ) {
            return parsed as Secret;
        }
        return null;
    } catch {
        return null;
    }
}

export function parseCookieValue(value: string): { id: string; key: Buffer } | null {
    const m = /^([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/.exec(value);
    if (!m) return null;
    const key = Buffer.from(m[2] ?? '', 'base64url');
    if (key.length !== KEY_BYTES) return null;
    return { id: m[1] ?? '', key };
}

export function safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export interface StoreOptions {
    idleMs: number;
    maxMs: number;
    tfaMs: number;
    now?: () => number;
}

export class SessionStore {
    private readonly entries = new Map<string, Entry>();
    private readonly opts: StoreOptions;
    private readonly now: () => number;
    /** Called when a session ends, so open console sockets can be closed. */
    onEnd: (id: string) => void = () => {};

    constructor(opts: StoreOptions) {
        this.opts = opts;
        this.now = opts.now ?? Date.now;
    }

    get size(): number {
        return this.entries.size;
    }

    create(kind: SessionMeta['kind'], userid: string, secret: Secret): { id: string; cookie: string; meta: SessionMeta } {
        const id = b64(randomBytes(ID_BYTES));
        const key = randomBytes(KEY_BYTES);
        const now = this.now();
        const meta: SessionMeta = {
            kind,
            userid,
            createdAt: now,
            lastSeen: now,
            ticketIssuedAt: now,
            csrf: b64(randomBytes(24)),
            attempts: 0,
        };
        this.entries.set(id, { meta, ...seal(key, id, secret) });
        return { id, cookie: `${id}.${b64(key)}`, meta };
    }

    /** Opens a session from its cookie value; expired sessions are removed. Touches lastSeen. */
    open(cookieValue: string | undefined, kind: SessionMeta['kind'], touch = true): OpenSession | null {
        if (!cookieValue) return null;
        const parsed = parseCookieValue(cookieValue);
        if (!parsed) return null;
        const entry = this.entries.get(parsed.id);
        if (!entry || entry.meta.kind !== kind) return null;
        const now = this.now();
        if (this.expired(entry.meta, now)) {
            this.destroy(parsed.id);
            return null;
        }
        const secret = unseal(parsed.key, parsed.id, entry);
        if (!secret) return null; // wrong key: leave the real session alone
        if (touch) entry.meta.lastSeen = now;
        return { id: parsed.id, meta: entry.meta, secret, key: parsed.key };
    }

    /** Replaces the secret (after a ticket renewal). */
    update(session: OpenSession, secret: Secret): void {
        const entry = this.entries.get(session.id);
        if (!entry) return;
        Object.assign(entry, seal(session.key, session.id, secret));
        entry.meta.ticketIssuedAt = this.now();
        session.secret = secret;
    }

    destroy(id: string): void {
        if (this.entries.delete(id)) this.onEnd(id);
    }

    expiresAt(meta: SessionMeta): number {
        if (meta.kind === 'tfa') return meta.createdAt + this.opts.tfaMs;
        return Math.min(meta.lastSeen + this.opts.idleMs, meta.createdAt + this.opts.maxMs);
    }

    expired(meta: SessionMeta, now = this.now()): boolean {
        return now >= this.expiresAt(meta);
    }

    sweep(): number {
        const now = this.now();
        let removed = 0;
        for (const [id, entry] of this.entries) {
            if (this.expired(entry.meta, now)) {
                this.destroy(id);
                removed += 1;
            }
        }
        return removed;
    }

    /** Ends every session of one user (not used by the API; for tests and future admin tools). */
    destroyUser(userid: string): void {
        for (const [id, entry] of this.entries) if (entry.meta.userid === userid) this.destroy(id);
    }
}

export interface CookieOptions {
    secure: boolean;
    maxAgeSeconds?: number;
}

export function cookieName(base: 'sid' | 'tfa', secure: boolean): string {
    return secure ? `__Host-lumen_${base}` : `lumen_${base}`;
}

export function serializeCookie(name: string, value: string, opts: CookieOptions): string {
    const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
    if (opts.secure) parts.push('Secure');
    if (opts.maxAgeSeconds !== undefined) parts.push(`Max-Age=${opts.maxAgeSeconds}`);
    return parts.join('; ');
}

export function readCookies(header: string | undefined): Map<string, string> {
    const out = new Map<string, string>();
    if (!header) return out;
    for (const part of header.split(';')) {
        const i = part.indexOf('=');
        if (i <= 0) continue;
        const name = part.slice(0, i).trim();
        if (!out.has(name)) out.set(name, part.slice(i + 1).trim());
    }
    return out;
}
