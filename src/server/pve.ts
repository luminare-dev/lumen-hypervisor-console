// Proxmox VE API client. Every call runs with the logged-in user's own ticket, so PVE's ACLs and
// pools decide what is allowed. Every call is checked against the allow-list first.

import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import { assertAllowed } from './allowlist.ts';
import type { Method } from './allowlist.ts';

export interface PveTls {
    ca: string | null;
    fingerprints: string[];
}

export interface Credentials {
    ticket: string;
    csrf?: string;
}

export class PveError extends Error {
    readonly status: number;
    readonly errors: Record<string, string>;
    constructor(status: number, message: string, errors: Record<string, string> = {}) {
        super(message);
        this.status = status;
        this.errors = errors;
    }
}

type Params = Record<string, string | number | boolean | undefined>;

const MAX_BODY = 8 * 1024 * 1024;

/**
 * An https agent that verifies the PVE certificate before any byte of a request is written:
 * with PVE_FINGERPRINT set, the SHA-256 fingerprint of the leaf certificate must match one of
 * the pins (the chain check is skipped only if no CA file is given, as PVE nodes usually run with
 * their own self-signed CA); otherwise the normal chain and host name checks apply.
 */
export class PinnedAgent extends https.Agent {
    private readonly pins: string[];
    private readonly caPem: string | null;

    constructor(opts: PveTls) {
        super({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8, timeout: 60_000 });
        this.pins = opts.fingerprints.map((f) => f.toUpperCase());
        this.caPem = opts.ca;
    }

    override createConnection(options: https.RequestOptions, callback?: (err: Error | null, stream: Duplex) => void): Duplex | undefined {
        const pinOnly = this.pins.length > 0 && !this.caPem;
        const socket = tls.connect({
            ...(options as tls.ConnectionOptions),
            ...(this.caPem ? { ca: this.caPem } : {}),
            rejectUnauthorized: !pinOnly,
        });
        let done = false;
        const finish = (err: Error | null) => {
            if (done) return;
            done = true;
            if (err) {
                socket.destroy();
                callback?.(err, socket);
            } else callback?.(null, socket);
        };
        socket.once('secureConnect', () => {
            if (this.pins.length > 0) {
                const fp = socket.getPeerCertificate().fingerprint256?.toUpperCase();
                if (!fp || !this.pins.includes(fp)) {
                    finish(new Error(`PVE certificate fingerprint ${fp ?? '(none)'} is not pinned`));
                    return;
                }
            }
            finish(null);
        });
        socket.once('error', (err) => finish(err));
        return undefined;
    }
}

export function encodePath(path: string): string {
    return path
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
}

export function formEncode(params: Params): string {
    const out = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v === undefined) continue;
        out.append(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    }
    return out.toString();
}

export interface UpgradeResult {
    response: http.IncomingMessage;
    socket: Duplex;
    head: Buffer;
}

export class PveClient {
    readonly base: URL;
    private readonly agent: http.Agent;
    private readonly timeoutMs: number;

    constructor(base: URL, tlsOpts: PveTls, timeoutMs: number) {
        this.base = base;
        this.timeoutMs = timeoutMs;
        this.agent =
            base.protocol === 'https:' ? new PinnedAgent(tlsOpts) : new http.Agent({ keepAlive: true, maxSockets: 32 });
    }

    close(): void {
        this.agent.destroy();
    }

    private options(method: Method, path: string, query: string, creds: Credentials | null, body: string | null) {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (creds) headers.Cookie = `PVEAuthCookie=${encodeURIComponent(creds.ticket)}`;
        if (creds?.csrf && method !== 'GET') headers.CSRFPreventionToken = creds.csrf;
        if (body !== null) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
            headers['Content-Length'] = String(Buffer.byteLength(body));
        }
        return {
            protocol: this.base.protocol,
            hostname: this.base.hostname.replace(/^\[|\]$/g, ''),
            port: this.base.port || (this.base.protocol === 'https:' ? 443 : 80),
            servername: isIP(this.base.hostname.replace(/^\[|\]$/g, '')) ? undefined : this.base.hostname,
            method,
            path: `/api2/json${encodePath(path)}${query ? `?${query}` : ''}`,
            headers,
            agent: this.agent,
        };
    }

    /** Calls PVE and returns `data` from the JSON answer, or throws PveError. */
    async call<T = unknown>(method: Method, path: string, params: Params = {}, creds: Credentials | null = null): Promise<T> {
        assertAllowed(method, path, params);
        const encoded = formEncode(params);
        const withBody = method === 'POST' || method === 'PUT';
        const opts = this.options(method, path, withBody ? '' : encoded, creds, withBody ? encoded : null);
        const lib = this.base.protocol === 'https:' ? https : http;

        return new Promise<T>((resolve, reject) => {
            const req = lib.request(opts, (res) => {
                const chunks: Buffer[] = [];
                let size = 0;
                res.on('data', (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > MAX_BODY) {
                        req.destroy(new PveError(502, 'PVE answer too large'));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => {
                    const status = res.statusCode ?? 502;
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json: { data?: unknown; errors?: Record<string, string>; message?: string } = {};
                    try {
                        json = text ? JSON.parse(text) : {};
                    } catch {
                        if (status < 400) {
                            reject(new PveError(502, 'PVE sent an answer that is not JSON'));
                            return;
                        }
                    }
                    if (status >= 400) {
                        const message = (res.statusMessage || json.message || `HTTP ${status}`).trim();
                        reject(new PveError(status, message, json.errors ?? {}));
                        return;
                    }
                    resolve(json.data as T);
                });
                res.on('error', reject);
            });
            req.setTimeout(this.timeoutMs, () => req.destroy(new PveError(504, 'PVE did not answer in time')));
            req.on('error', (err) => reject(err instanceof PveError ? err : new PveError(502, `PVE not reachable: ${err.message}`)));
            if (withBody) req.write(encoded);
            req.end();
        });
    }

    /**
     * Opens a WebSocket to PVE (vncwebsocket) and returns the raw upgraded socket. The browser's
     * own Sec-WebSocket-Key is forwarded, so PVE's Sec-WebSocket-Accept is valid for the browser
     * and the frames can be piped through unchanged.
     */
    upgrade(path: string, params: Params, creds: Credentials, wsHeaders: Record<string, string>): Promise<UpgradeResult> {
        assertAllowed('GET', path, params);
        const opts = this.options('GET', path, formEncode(params), creds, null);
        Object.assign(opts.headers, wsHeaders, { Connection: 'Upgrade', Upgrade: 'websocket' });
        const lib = this.base.protocol === 'https:' ? https : http;
        return new Promise((resolve, reject) => {
            const req = lib.request(opts);
            req.setTimeout(this.timeoutMs, () => req.destroy(new PveError(504, 'PVE did not answer in time')));
            req.on('upgrade', (response, socket, head) => {
                req.setTimeout(0);
                resolve({ response, socket, head });
            });
            req.on('response', (res) => {
                res.resume();
                reject(new PveError(res.statusCode ?? 502, res.statusMessage || 'PVE refused the console socket'));
            });
            req.on('error', (err) => reject(err instanceof PveError ? err : new PveError(502, `PVE not reachable: ${err.message}`)));
            req.end();
        });
    }
}

// --------------------------------------------------------------------------------------------
// Login and ticket renewal (POST /access/ticket)
// --------------------------------------------------------------------------------------------

export interface TicketAnswer {
    username: string;
    ticket: string;
    CSRFPreventionToken: string;
    NeedTFA?: number;
}

export type TfaChallenge = { totp: boolean; recovery: boolean; yubico: boolean; webauthn: boolean };

/** A TFA ticket looks like `PVE:!tfa!<url-encoded challenge JSON>:<time>::<signature>`. */
export function parseTfaChallenge(ticket: string): TfaChallenge | null {
    const part = ticket.split(':')[1] ?? '';
    if (!part.startsWith('!tfa!')) return null;
    try {
        const raw: unknown = JSON.parse(decodeURIComponent(part.slice(5)));
        const c = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
        const present = (v: unknown) => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && v.length === 0);
        return {
            totp: present(c.totp),
            recovery: present(c.recovery),
            yubico: present(c.yubico),
            webauthn: present(c.webauthn) || present(c.u2f),
        };
    } catch {
        return null;
    }
}

export function isTicketAnswer(v: unknown): v is TicketAnswer {
    if (typeof v !== 'object' || v === null) return false;
    const a = v as Record<string, unknown>;
    return typeof a.ticket === 'string' && typeof a.username === 'string' && typeof a.CSRFPreventionToken === 'string';
}
