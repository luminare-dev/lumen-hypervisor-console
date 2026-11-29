// The console's HTTP API. Each handler validates its input, runs PVE calls with the user's own
// ticket and returns plain JSON. See docs/api.md for the list and docs/security.md for the model.

import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
    Backup,
    BackupStorage,
    ConsoleTicket,
    Guest,
    GuestDetail,
    Iso,
    LoginResponse,
    PowerAction,
    Realm,
    RrdPoint,
    SessionInfo,
    Snapshot,
    TaskStarted,
    TfaMethod,
} from '../shared/api.ts';
import { NotAllowed } from './allowlist.ts';
import type { Method } from './allowlist.ts';
import { Audit } from './audit.ts';
import type { Config, Feature } from './config.ts';
import {
    capsFromPermissions,
    cdromDrives,
    filterGuests,
    hardwareFromConfig,
    parseUpid,
    tasksForGuests,
    toTask,
} from './guests.ts';
import { HttpError, clientIp, readJson, securityHeaders, sendError, sendJson, serveStatic } from './http.ts';
import { PveClient, PveError, isTicketAnswer, parseTfaChallenge } from './pve.ts';
import { LIMITS, RateLimiter } from './ratelimit.ts';
import { SessionStore, cookieName, readCookies, safeEqual, serializeCookie } from './session.ts';
import type { OpenSession } from './session.ts';
import { BadRequest, PATTERNS, check, isObject, oneOf, text, vmid as parseVmid } from './validate.ts';
import { ConsoleBroker } from './console.ts';

type Params = Record<string, string | number | boolean | undefined>;

export interface Ctx {
    req: IncomingMessage;
    res: ServerResponse;
    url: URL;
    ip: string;
    params: Record<string, string>;
    body: Record<string, unknown>;
    session: OpenSession | null;
}

interface Route {
    method: string;
    path: RegExp;
    auth: boolean;
    feature?: Feature;
    handler: (ctx: Ctx) => Promise<unknown>;
}

const POWER: readonly PowerAction[] = ['start', 'stop', 'shutdown', 'reboot', 'reset'];
const LOGIN_REALM_TYPES = ['pam', 'pve', 'ldap', 'ad'];
const GUEST_CACHE_MS = 5_000;

export interface AppDeps {
    config: Config;
    pve: PveClient;
    audit: Audit;
    now?: () => number;
}

export class App {
    readonly config: Config;
    readonly pve: PveClient;
    readonly store: SessionStore;
    readonly limiter: RateLimiter;
    readonly audit: Audit;
    readonly consoles: ConsoleBroker;
    private readonly now: () => number;
    private readonly routes: Route[];
    private readonly renewing = new Map<string, Promise<void>>();
    private readonly guestCache = new Map<string, { at: number; guests: Guest[] }>();
    private realmCache: { at: number; realms: Realm[] } | null = null;
    private readonly timer: NodeJS.Timeout;

    constructor(deps: AppDeps) {
        this.config = deps.config;
        this.pve = deps.pve;
        this.audit = deps.audit;
        this.now = deps.now ?? Date.now;
        this.store = new SessionStore({
            idleMs: deps.config.sessionIdleMs,
            maxMs: deps.config.sessionMaxMs,
            tfaMs: 3 * 60_000,
            now: this.now,
        });
        this.limiter = new RateLimiter(this.now);
        this.consoles = new ConsoleBroker(this);
        this.store.onEnd = (id) => {
            this.consoles.endSession(id);
            this.guestCache.delete(id);
        };
        this.routes = this.buildRoutes();
        this.timer = setInterval(() => {
            this.store.sweep();
            this.limiter.sweep();
            this.consoles.sweep();
        }, 30_000);
        this.timer.unref();
    }

    close(): void {
        clearInterval(this.timer);
        this.consoles.closeAll();
    }

    // ----------------------------------------------------------------------------------------
    // Request entry
    // ----------------------------------------------------------------------------------------

    async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        securityHeaders(res, this.config.secureCookies);
        const ip = clientIp(req, this.config.trustProxy);
        let url: URL;
        try {
            url = new URL(req.url ?? '/', 'http://local');
        } catch {
            sendError(res, new HttpError(400, 'bad_request', 'bad url'));
            return;
        }
        const method = req.method ?? 'GET';
        try {
            if (!url.pathname.startsWith('/api/')) {
                if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'bad_request', 'method not allowed');
                serveStatic(this.config.webDir, url.pathname, res, method === 'HEAD');
                return;
            }
            const ctx: Ctx = { req, res, url, ip, params: {}, body: {}, session: null };
            const route = this.match(method, url.pathname, ctx);
            if (!route) throw new HttpError(404, 'not_found', 'no such endpoint');
            if (route.feature && !this.config.features.has(route.feature)) {
                throw new HttpError(404, 'not_found', `${route.feature} is turned off on this console`);
            }
            const write = method !== 'GET' && method !== 'HEAD';
            if (write) this.checkOrigin(req);
            if (route.auth) {
                ctx.session = await this.requireSession(req, ip);
                if (write) this.checkCsrf(req, ctx.session);
            } else {
                const wait = this.limiter.hit(`public:${ip}`, LIMITS.publicPerIp);
                if (wait) throw new HttpError(429, 'rate_limited', 'too many requests', { 'Retry-After': String(wait) });
            }
            if (write) ctx.body = await readJson(req);
            const result = await route.handler(ctx);
            if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
        } catch (err) {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            sendError(res, this.toHttpError(err));
        }
    }

    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
        this.consoles.upgrade(req, socket, head).catch(() => socket.destroy());
    }

    private match(method: string, path: string, ctx: Ctx): Route | null {
        for (const route of this.routes) {
            if (route.method !== method) continue;
            const m = route.path.exec(path);
            if (!m) continue;
            ctx.params = { ...(m.groups ?? {}) };
            return route;
        }
        return null;
    }

    toHttpError(err: unknown): HttpError {
        if (err instanceof HttpError) return err;
        if (err instanceof BadRequest) return new HttpError(400, 'bad_request', err.message);
        if (err instanceof NotAllowed) return new HttpError(400, 'bad_request', 'request not allowed');
        if (err instanceof PveError) {
            if (err.status === 401) return new HttpError(401, 'unauthorized', 'not logged in');
            if (err.status === 403) return new HttpError(403, 'forbidden', err.message);
            if (err.status === 400) {
                const detail = Object.entries(err.errors)
                    .map(([k, v]) => `${k}: ${String(v).trim()}`)
                    .join('; ');
                return new HttpError(400, 'bad_request', detail ? `${err.message} (${detail})` : err.message);
            }
            if (err.status === 500) return new HttpError(409, 'conflict', err.message);
            return new HttpError(502, 'upstream', err.message);
        }
        process.stderr.write(`unexpected error: ${(err as Error)?.stack ?? String(err)}\n`);
        return new HttpError(500, 'upstream', 'internal error');
    }

    // ----------------------------------------------------------------------------------------
    // Sessions, CSRF, origin
    // ----------------------------------------------------------------------------------------

    private checkOrigin(req: IncomingMessage): void {
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'forbidden', 'cross-site request');
        if (origin !== this.config.publicOrigin) throw new HttpError(403, 'forbidden', 'bad origin');
    }

    private checkCsrf(req: IncomingMessage, session: OpenSession): void {
        const token = req.headers['x-csrf-token'];
        if (typeof token !== 'string' || !safeEqual(token, session.meta.csrf)) {
            throw new HttpError(403, 'forbidden', 'missing or wrong CSRF token');
        }
    }

    sessionCookie(req: IncomingMessage, kind: 'sid' | 'tfa'): string | undefined {
        return readCookies(req.headers.cookie).get(cookieName(kind, this.config.secureCookies));
    }

    /** Opens the session of a request (also used by the console socket). */
    async openSession(req: IncomingMessage, touch = true): Promise<OpenSession | null> {
        const session = this.store.open(this.sessionCookie(req, 'sid'), 'session', touch);
        if (!session) return null;
        await this.ensureFreshTicket(session);
        return this.store.open(this.sessionCookie(req, 'sid'), 'session', false) ? session : null;
    }

    private async requireSession(req: IncomingMessage, ip: string): Promise<OpenSession> {
        const session = await this.openSession(req);
        if (!session) throw new HttpError(401, 'unauthorized', 'not logged in');
        const wait = this.limiter.hit(`api:${session.id}`, LIMITS.apiPerSession);
        if (wait) {
            this.audit.log({ action: 'api', result: 'limited', user: session.meta.userid, ip });
            throw new HttpError(429, 'rate_limited', 'too many requests', { 'Retry-After': String(wait) });
        }
        if (req.method !== 'GET') {
            const w = this.limiter.hit(`write:${session.id}`, LIMITS.writePerSession);
            if (w) throw new HttpError(429, 'rate_limited', 'too many changes in a short time', { 'Retry-After': String(w) });
        }
        return session;
    }

    private async ensureFreshTicket(session: OpenSession): Promise<void> {
        if (this.now() - session.meta.ticketIssuedAt < this.config.ticketRenewMs) return;
        let pending = this.renewing.get(session.id);
        if (!pending) {
            pending = this.renewTicket(session).finally(() => this.renewing.delete(session.id));
            this.renewing.set(session.id, pending);
        }
        await pending;
    }

    /** PVE renews a ticket when it is sent as the password of a new login (POST /access/ticket). */
    private async renewTicket(session: OpenSession): Promise<void> {
        try {
            const answer = await this.pve.call('POST', '/access/ticket', {
                username: session.meta.userid,
                password: session.secret.ticket,
            });
            if (!isTicketAnswer(answer)) throw new PveError(502, 'unexpected ticket answer');
            this.store.update(session, { ticket: answer.ticket, pveCsrf: answer.CSRFPreventionToken });
            this.audit.log({ action: 'ticket.renew', result: 'ok', user: session.meta.userid });
        } catch (err) {
            if (err instanceof PveError && err.status === 401) {
                this.audit.log({ action: 'ticket.renew', result: 'fail', user: session.meta.userid });
                this.store.destroy(session.id);
                return;
            }
            // PVE unreachable for a moment: keep the current ticket (valid for 2 hours) and retry later.
            this.audit.log({ action: 'ticket.renew', result: 'error', user: session.meta.userid, detail: (err as Error).message });
        }
    }

    sessionInfo(session: OpenSession): SessionInfo & { features: Feature[]; scope: string } {
        return {
            user: session.meta.userid,
            csrf: session.meta.csrf,
            expiresAt: this.store.expiresAt(session.meta),
            idleSeconds: Math.round(this.config.sessionIdleMs / 1000),
            features: [...this.config.features],
            scope: this.config.guestScope,
        };
    }

    private setCookie(res: ServerResponse, kind: 'sid' | 'tfa', value: string, maxAge?: number): void {
        const name = cookieName(kind, this.config.secureCookies);
        const cookie = serializeCookie(name, value, { secure: this.config.secureCookies, maxAgeSeconds: maxAge });
        const prev = res.getHeader('Set-Cookie');
        const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
        res.setHeader('Set-Cookie', [...list, cookie]);
    }

    // ----------------------------------------------------------------------------------------
    // PVE helpers
    // ----------------------------------------------------------------------------------------

    /** One PVE call with the session's ticket. A 401 from PVE ends the session. */
    async pveCall<T = unknown>(ctx: Ctx, method: Method, path: string, params: Params = {}): Promise<T> {
        const session = ctx.session;
        if (!session) throw new HttpError(401, 'unauthorized', 'not logged in');
        try {
            return await this.pve.call<T>(method, path, params, {
                ticket: session.secret.ticket,
                csrf: session.secret.pveCsrf,
            });
        } catch (err) {
            if (err instanceof PveError && err.status === 401) {
                this.store.destroy(session.id);
                this.setCookie(ctx.res, 'sid', '', 0);
            }
            if (err instanceof PveError && err.status === 403) {
                this.audit.log({ action: 'pve', result: 'denied', user: session.meta.userid, ip: ctx.ip, target: `${method} ${path}`, detail: err.message });
            }
            throw err;
        }
    }

    async visibleGuests(ctx: Ctx, fresh = false): Promise<Guest[]> {
        const id = ctx.session?.id ?? '';
        const cached = this.guestCache.get(id);
        if (!fresh && cached && this.now() - cached.at < GUEST_CACHE_MS) return cached.guests;
        const resources = await this.pveCall(ctx, 'GET', '/cluster/resources', { type: 'vm' });
        const guests = filterGuests(resources, { scope: this.config.guestScope, pools: this.config.pools });
        this.guestCache.set(id, { at: this.now(), guests });
        return guests;
    }

    /** The guest named in the URL, if the user can see it; 404 otherwise (also for hidden ones). */
    async guest(ctx: Ctx): Promise<Guest> {
        const id = parseVmid(ctx.params.vmid);
        const guests = await this.visibleGuests(ctx);
        const found = guests.find((g) => g.vmid === id) ?? (await this.visibleGuests(ctx, true)).find((g) => g.vmid === id);
        if (!found) throw new HttpError(404, 'not_found', 'guest not found');
        return found;
    }

    private base(g: Guest): string {
        return `/nodes/${g.node}/${g.type}/${g.vmid}`;
    }

    private log(ctx: Ctx, action: string, target: string, detail = ''): void {
        this.audit.log({ action, result: 'ok', user: ctx.session?.meta.userid, ip: ctx.ip, target, detail });
    }

    private async realms(): Promise<Realm[]> {
        if (this.realmCache && this.now() - this.realmCache.at < 60_000) return this.realmCache.realms;
        const list = await this.pve.call<unknown[]>('GET', '/access/domains');
        const realms: Realm[] = [];
        for (const r of Array.isArray(list) ? list : []) {
            if (!isObject(r) || typeof r.realm !== 'string' || typeof r.type !== 'string') continue;
            if (!PATTERNS.realm.test(r.realm) || !LOGIN_REALM_TYPES.includes(r.type)) continue;
            if (this.config.realms && !this.config.realms.includes(r.realm)) continue;
            realms.push({
                realm: r.realm,
                type: r.type,
                comment: typeof r.comment === 'string' ? r.comment.slice(0, 120) : '',
                default: r.default === 1 || r.default === true,
            });
        }
        this.realmCache = { at: this.now(), realms };
        return realms;
    }

    private async task(ctx: Ctx, g: Guest, action: string, upid: unknown, detail = ''): Promise<TaskStarted> {
        this.guestCache.delete(ctx.session?.id ?? '');
        if (typeof upid !== 'string' || !PATTERNS.upid.test(upid)) {
            this.log(ctx, action, `${g.type}/${g.vmid}`, detail);
            return { upid: '', node: g.node };
        }
        this.log(ctx, action, `${g.type}/${g.vmid}`, detail || upid);
        return { upid, node: g.node };
    }

    // ----------------------------------------------------------------------------------------
    // Routes
    // ----------------------------------------------------------------------------------------

    private buildRoutes(): Route[] {
        const G = '/api/guests/(?<vmid>[0-9]{3,9})';
        const r = (method: string, path: string, auth: boolean, handler: Route['handler'], feature?: Feature): Route => ({
            method,
            path: new RegExp(`^${path}$`),
            auth,
            handler,
            feature,
        });
        return [
            r('GET', '/api/health', false, async () => ({ ok: true })),
            r('GET', '/api/realms', false, async () => this.realms()),
            r('POST', '/api/login', false, (ctx) => this.login(ctx)),
            r('POST', '/api/login/tfa', false, (ctx) => this.loginTfa(ctx)),
            r('POST', '/api/logout', true, (ctx) => this.logout(ctx)),
            r('GET', '/api/session', true, async (ctx) => this.sessionInfo(ctx.session as OpenSession)),
            r('GET', '/api/guests', true, (ctx) => this.visibleGuests(ctx, true)),
            r('GET', G, true, (ctx) => this.guestDetail(ctx)),
            r('GET', `${G}/rrd`, true, (ctx) => this.rrd(ctx)),
            r('POST', `${G}/power`, true, (ctx) => this.power(ctx)),
            r('GET', `${G}/hardware`, true, async (ctx) => {
                const g = await this.guest(ctx);
                return hardwareFromConfig(await this.pveCall(ctx, 'GET', `${this.base(g)}/config`), g.type);
            }),
            r('GET', `${G}/tasks`, true, async (ctx) => {
                const g = await this.guest(ctx);
                const list = await this.pveCall(ctx, 'GET', `/nodes/${g.node}/tasks`, { vmid: g.vmid, limit: 50 });
                return tasksForGuests(list, new Set([g.vmid]));
            }),
            r('GET', `${G}/snapshots`, true, (ctx) => this.snapshots(ctx), 'snapshots'),
            r('POST', `${G}/snapshots`, true, (ctx) => this.snapshotCreate(ctx), 'snapshots'),
            r('POST', `${G}/snapshots/(?<snap>[A-Za-z][A-Za-z0-9_-]{1,39})/rollback`, true, (ctx) => this.snapshotRollback(ctx), 'snapshots'),
            r('DELETE', `${G}/snapshots/(?<snap>[A-Za-z][A-Za-z0-9_-]{1,39})`, true, (ctx) => this.snapshotDelete(ctx), 'snapshots'),
            r('GET', `${G}/backups`, true, (ctx) => this.backups(ctx), 'backups'),
            r('POST', `${G}/backups`, true, (ctx) => this.backupStart(ctx), 'backups'),
            r('POST', `${G}/restore`, true, (ctx) => this.restore(ctx), 'restore'),
            r('GET', `${G}/media`, true, (ctx) => this.media(ctx), 'iso'),
            r('POST', `${G}/media`, true, (ctx) => this.mediaSet(ctx), 'iso'),
            r('POST', `${G}/console`, true, (ctx) => this.consoleOpen(ctx), 'console'),
            r('GET', '/api/tasks', true, async (ctx) => {
                const guests = await this.visibleGuests(ctx);
                const list = await this.pveCall(ctx, 'GET', '/cluster/tasks');
                return tasksForGuests(list, new Set(guests.map((g) => g.vmid))).slice(0, 100);
            }),
            r('GET', '/api/tasks/(?<upid>UPID[^/]{10,240})', true, (ctx) => this.taskDetail(ctx)),
        ];
    }

    // --- login ---------------------------------------------------------------------------

    private async login(ctx: Ctx): Promise<LoginResponse> {
        const wait = this.limiter.hit(`login-ip:${ctx.ip}`, { ...LIMITS.loginPerIp, max: this.config.loginAttemptsPerIp });
        if (wait) {
            this.audit.log({ action: 'login', result: 'limited', ip: ctx.ip });
            throw new HttpError(429, 'rate_limited', 'too many login attempts', { 'Retry-After': String(wait) });
        }
        const username = check('username', ctx.body.username);
        const realm = check('realm', ctx.body.realm);
        const password = text(ctx.body.password, 1024, 'password');
        if (password === '') throw new BadRequest('invalid password');
        const realms = await this.realms();
        if (!realms.some((r) => r.realm === realm)) throw new BadRequest('this realm cannot log in here');
        const userid = `${username}@${realm}`;
        const lockKey = `login-user:${userid.toLowerCase()}`;
        const locked = this.limiter.blocked(lockKey, LIMITS.loginFailPerUser);
        if (locked) {
            this.audit.log({ action: 'login', result: 'limited', user: userid, ip: ctx.ip });
            throw new HttpError(429, 'rate_limited', 'too many failed logins for this user', { 'Retry-After': String(locked) });
        }

        let answer: unknown;
        try {
            answer = await this.pve.call('POST', '/access/ticket', { username: userid, password });
        } catch (err) {
            if (err instanceof PveError && (err.status === 401 || err.status === 403)) {
                this.limiter.hit(lockKey, LIMITS.loginFailPerUser);
                this.audit.log({ action: 'login', result: 'fail', user: userid, ip: ctx.ip });
                throw new HttpError(401, 'unauthorized', 'login failed');
            }
            throw err;
        }
        if (!isTicketAnswer(answer)) throw new HttpError(502, 'upstream', 'unexpected login answer');

        if (answer.NeedTFA) {
            const challenge = parseTfaChallenge(answer.ticket);
            const methods: TfaMethod[] = [];
            if (challenge?.totp) methods.push('totp');
            if (challenge?.yubico) methods.push('yubico');
            if (challenge?.recovery) methods.push('recovery');
            if (methods.length === 0) {
                this.audit.log({ action: 'login', result: 'fail', user: userid, ip: ctx.ip, detail: 'only WebAuthn second factor' });
                throw new HttpError(403, 'forbidden', 'this account only has WebAuthn or U2F as second factor; add TOTP or recovery keys in PVE');
            }
            const pending = this.store.create('tfa', answer.username, { ticket: answer.ticket, pveCsrf: '' });
            this.setCookie(ctx.res, 'tfa', pending.cookie, 180);
            this.audit.log({ action: 'login', result: 'ok', user: answer.username, ip: ctx.ip, detail: 'second factor needed' });
            return { status: 'tfa', methods };
        }
        return this.startSession(ctx, answer.username, answer.ticket, answer.CSRFPreventionToken, lockKey);
    }

    private startSession(ctx: Ctx, userid: string, ticket: string, pveCsrf: string, lockKey: string): LoginResponse {
        if (!PATTERNS.userid.test(userid) && !/^[^\s:/]+@[A-Za-z][A-Za-z0-9._-]*$/.test(userid)) {
            throw new HttpError(502, 'upstream', 'unexpected user id from PVE');
        }
        this.limiter.reset(lockKey);
        const created = this.store.create('session', userid, { ticket, pveCsrf });
        this.setCookie(ctx.res, 'sid', created.cookie);
        this.audit.log({ action: 'login', result: 'ok', user: userid, ip: ctx.ip });
        const session = this.store.open(created.cookie, 'session') as OpenSession;
        return { status: 'ok', session: this.sessionInfo(session) };
    }

    private async loginTfa(ctx: Ctx): Promise<LoginResponse> {
        const pending = this.store.open(this.sessionCookie(ctx.req, 'tfa'), 'tfa');
        if (!pending) throw new HttpError(401, 'unauthorized', 'the login step expired, start again');
        const wait = this.limiter.hit(`tfa:${pending.id}`, LIMITS.tfaPerSession);
        if (wait) {
            this.store.destroy(pending.id);
            this.audit.log({ action: 'login.tfa', result: 'limited', user: pending.meta.userid, ip: ctx.ip });
            throw new HttpError(429, 'rate_limited', 'too many wrong codes, start again');
        }
        const method = oneOf(ctx.body.method, ['totp', 'recovery', 'yubico'] as const, 'method');
        const code = text(ctx.body.code, 64, 'code').replace(/\s+/g, '');
        const shape = { totp: /^[0-9]{6,8}$/, recovery: /^[A-Za-z0-9-]{4,64}$/, yubico: /^[a-z]{32,64}$/ }[method];
        if (!shape.test(code)) throw new BadRequest('invalid code');
        const lockKey = `login-user:${pending.meta.userid.toLowerCase()}`;
        let answer: unknown;
        try {
            answer = await this.pve.call('POST', '/access/ticket', {
                username: pending.meta.userid,
                password: `${method}:${code}`,
                'tfa-challenge': pending.secret.ticket,
            });
        } catch (err) {
            if (err instanceof PveError && (err.status === 401 || err.status === 403)) {
                this.limiter.hit(lockKey, LIMITS.loginFailPerUser);
                this.audit.log({ action: 'login.tfa', result: 'fail', user: pending.meta.userid, ip: ctx.ip, detail: method });
                throw new HttpError(401, 'unauthorized', 'wrong code');
            }
            throw err;
        }
        if (!isTicketAnswer(answer) || answer.NeedTFA) throw new HttpError(502, 'upstream', 'unexpected login answer');
        this.store.destroy(pending.id);
        this.setCookie(ctx.res, 'tfa', '', 0);
        return this.startSession(ctx, answer.username, answer.ticket, answer.CSRFPreventionToken, lockKey);
    }

    private async logout(ctx: Ctx): Promise<{ ok: true }> {
        const session = ctx.session as OpenSession;
        this.store.destroy(session.id);
        this.setCookie(ctx.res, 'sid', '', 0);
        this.audit.log({ action: 'logout', result: 'ok', user: session.meta.userid, ip: ctx.ip });
        return { ok: true };
    }

    // --- guests --------------------------------------------------------------------------

    private async guestDetail(ctx: Ctx): Promise<GuestDetail> {
        const g = await this.guest(ctx);
        const [status, perms] = await Promise.all([
            this.pveCall<Record<string, unknown>>(ctx, 'GET', `${this.base(g)}/status/current`),
            this.pveCall(ctx, 'GET', '/access/permissions', { path: `/vms/${g.vmid}` }),
        ]);
        const s = isObject(status) ? status : {};
        const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
        const ha = isObject(s.ha) && typeof s.ha.state === 'string' ? s.ha.state : '';
        return {
            ...g,
            status: typeof s.status === 'string' ? s.status : g.status,
            cpu: num(s.cpu, g.cpu),
            maxcpu: num(s.cpus, g.maxcpu),
            mem: num(s.mem, g.mem),
            maxmem: num(s.maxmem, g.maxmem),
            disk: num(s.disk, g.disk),
            maxdisk: num(s.maxdisk, g.maxdisk),
            uptime: num(s.uptime, g.uptime),
            lock: typeof s.lock === 'string' ? s.lock : g.lock,
            qmpstatus: typeof s.qmpstatus === 'string' ? s.qmpstatus : '',
            ha,
            caps: capsFromPermissions(perms, g.vmid),
        };
    }

    private async rrd(ctx: Ctx): Promise<RrdPoint[]> {
        const g = await this.guest(ctx);
        const timeframe = check('timeframe', ctx.url.searchParams.get('timeframe') ?? 'hour');
        const data = await this.pveCall<unknown[]>(ctx, 'GET', `${this.base(g)}/rrddata`, { timeframe, cf: 'AVERAGE' });
        const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        return (Array.isArray(data) ? data : [])
            .filter(isObject)
            .map((p) => ({
                time: n(p.time) ?? 0,
                cpu: n(p.cpu),
                mem: n(p.mem),
                maxmem: n(p.maxmem),
                netin: n(p.netin),
                netout: n(p.netout),
                diskread: n(p.diskread),
                diskwrite: n(p.diskwrite),
            }))
            .filter((p) => p.time > 0);
    }

    private async power(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const action = oneOf(ctx.body.action, POWER, 'action');
        if (ctx.body.confirm !== true) throw new BadRequest('confirm the action');
        if (action === 'reset' && g.type !== 'qemu') throw new BadRequest('containers cannot be reset');
        const upid = await this.pveCall(ctx, 'POST', `${this.base(g)}/status/${action}`);
        return this.task(ctx, g, `power.${action}`, upid);
    }

    // --- snapshots -----------------------------------------------------------------------

    private async snapshots(ctx: Ctx): Promise<Snapshot[]> {
        const g = await this.guest(ctx);
        const list = await this.pveCall<unknown[]>(ctx, 'GET', `${this.base(g)}/snapshot`);
        return (Array.isArray(list) ? list : [])
            .filter(isObject)
            .filter((s) => typeof s.name === 'string' && s.name !== 'current' && PATTERNS.snapshot.test(s.name))
            .map((s) => ({
                name: s.name as string,
                description: typeof s.description === 'string' ? s.description : '',
                snaptime: typeof s.snaptime === 'number' ? s.snaptime : 0,
                vmstate: s.vmstate === 1 || s.vmstate === true,
                parent: typeof s.parent === 'string' ? s.parent : '',
            }))
            .sort((a, b) => b.snaptime - a.snaptime);
    }

    private async snapshotCreate(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const name = check('snapshot', ctx.body.name);
        const description = text(ctx.body.description, 500, 'description');
        const vmstate = ctx.body.vmstate === true && g.type === 'qemu' && g.status === 'running';
        const upid = await this.pveCall(ctx, 'POST', `${this.base(g)}/snapshot`, {
            snapname: name,
            description: description || undefined,
            vmstate: g.type === 'qemu' ? (vmstate ? 1 : undefined) : undefined,
        });
        return this.task(ctx, g, 'snapshot.create', upid, name);
    }

    private typed(ctx: Ctx, expected: string): void {
        if (ctx.body.confirm !== expected) throw new BadRequest('type the name to confirm');
    }

    private async snapshotRollback(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const name = check('snapshot', ctx.params.snap);
        this.typed(ctx, name);
        const upid = await this.pveCall(ctx, 'POST', `${this.base(g)}/snapshot/${name}/rollback`);
        return this.task(ctx, g, 'snapshot.rollback', upid, name);
    }

    private async snapshotDelete(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const name = check('snapshot', ctx.params.snap);
        this.typed(ctx, name);
        const upid = await this.pveCall(ctx, 'DELETE', `${this.base(g)}/snapshot/${name}`);
        return this.task(ctx, g, 'snapshot.delete', upid, name);
    }

    // --- backups -------------------------------------------------------------------------

    private async backupStorages(ctx: Ctx, g: Guest): Promise<BackupStorage[]> {
        const list = await this.pveCall<unknown[]>(ctx, 'GET', `/nodes/${g.node}/storage`, { content: 'backup' });
        const allowed = this.config.backupStorages;
        return (Array.isArray(list) ? list : [])
            .filter(isObject)
            .filter((s) => typeof s.storage === 'string' && PATTERNS.storage.test(s.storage))
            .filter((s) => s.enabled !== 0 && s.active !== 0)
            .filter((s) => !allowed || allowed.includes(s.storage as string))
            .map((s) => ({
                storage: s.storage as string,
                type: typeof s.type === 'string' ? s.type : '',
                avail: typeof s.avail === 'number' ? s.avail : 0,
                total: typeof s.total === 'number' ? s.total : 0,
            }));
    }

    private async backupList(ctx: Ctx, g: Guest, storage: string): Promise<Backup[]> {
        const list = await this.pveCall<unknown[]>(ctx, 'GET', `/nodes/${g.node}/storage/${storage}/content`, {
            content: 'backup',
            vmid: g.vmid,
        });
        return (Array.isArray(list) ? list : [])
            .filter(isObject)
            .filter((b) => typeof b.volid === 'string' && PATTERNS.backupVolid.test(b.volid))
            .filter((b) => b.vmid === g.vmid || b.vmid === String(g.vmid))
            .map((b) => ({
                volid: b.volid as string,
                storage,
                size: typeof b.size === 'number' ? b.size : 0,
                ctime: typeof b.ctime === 'number' ? b.ctime : 0,
                format: typeof b.format === 'string' ? b.format : '',
                notes: typeof b.notes === 'string' ? b.notes.slice(0, 300) : '',
                protected: b.protected === 1 || b.protected === true,
            }));
    }

    private async backups(ctx: Ctx): Promise<{ storages: BackupStorage[]; backups: Backup[]; denied: string[] }> {
        const g = await this.guest(ctx);
        const storages = await this.backupStorages(ctx, g);
        const backups: Backup[] = [];
        const denied: string[] = [];
        for (const s of storages) {
            try {
                backups.push(...(await this.backupList(ctx, g, s.storage)));
            } catch (err) {
                if (err instanceof PveError && err.status === 403) denied.push(s.storage);
                else throw err;
            }
        }
        backups.sort((a, b) => b.ctime - a.ctime);
        return { storages, backups, denied };
    }

    private async backupStart(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const storage = check('storage', ctx.body.storage);
        const mode = oneOf(ctx.body.mode ?? 'snapshot', ['snapshot', 'suspend', 'stop'] as const, 'mode');
        const storages = await this.backupStorages(ctx, g);
        if (!storages.some((s) => s.storage === storage)) throw new BadRequest('backups to this storage are not allowed');
        const upid = await this.pveCall(ctx, 'POST', `/nodes/${g.node}/vzdump`, {
            vmid: g.vmid,
            storage,
            mode,
            compress: 'zstd',
            'notes-template': '{{guestname}} (Lumen console)',
        });
        return this.task(ctx, g, 'backup.start', upid, storage);
    }

    private async restore(ctx: Ctx): Promise<TaskStarted> {
        const g = await this.guest(ctx);
        const volid = check('backupVolid', ctx.body.volid);
        this.typed(ctx, String(g.vmid));
        const storage = volid.split(':')[0] ?? '';
        const storages = await this.backupStorages(ctx, g);
        if (!storages.some((s) => s.storage === storage)) throw new BadRequest('restores from this storage are not allowed');
        const known = await this.backupList(ctx, g, storage);
        if (!known.some((b) => b.volid === volid)) throw new BadRequest('this backup does not belong to this guest');
        const current = await this.pveCall<Record<string, unknown>>(ctx, 'GET', `${this.base(g)}/status/current`);
        if (!isObject(current) || current.status !== 'stopped') throw new HttpError(409, 'conflict', 'stop the guest before restoring');
        const upid =
            g.type === 'qemu'
                ? await this.pveCall(ctx, 'POST', `/nodes/${g.node}/qemu`, { vmid: g.vmid, archive: volid, force: 1 })
                : await this.pveCall(ctx, 'POST', `/nodes/${g.node}/lxc`, { vmid: g.vmid, ostemplate: volid, restore: 1, force: 1 });
        return this.task(ctx, g, 'backup.restore', upid, volid);
    }

    // --- ISO media -----------------------------------------------------------------------

    private async isoList(ctx: Ctx, g: Guest): Promise<Iso[]> {
        const storages = await this.pveCall<unknown[]>(ctx, 'GET', `/nodes/${g.node}/storage`, { content: 'iso' });
        const allowed = this.config.isoStorages;
        const isos: Iso[] = [];
        for (const s of Array.isArray(storages) ? storages : []) {
            if (!isObject(s) || typeof s.storage !== 'string' || !PATTERNS.storage.test(s.storage)) continue;
            if (allowed && !allowed.includes(s.storage)) continue;
            if (s.enabled === 0 || s.active === 0) continue;
            let content: unknown[] = [];
            try {
                content = await this.pveCall<unknown[]>(ctx, 'GET', `/nodes/${g.node}/storage/${s.storage}/content`, { content: 'iso' });
            } catch (err) {
                if (err instanceof PveError && err.status === 403) continue;
                throw err;
            }
            for (const c of Array.isArray(content) ? content : []) {
                if (!isObject(c) || typeof c.volid !== 'string' || !PATTERNS.isoVolid.test(c.volid)) continue;
                isos.push({ volid: c.volid, name: c.volid.split('/').pop() ?? c.volid, size: typeof c.size === 'number' ? c.size : 0 });
            }
        }
        return isos.sort((a, b) => a.name.localeCompare(b.name));
    }

    private async media(ctx: Ctx): Promise<{ drives: { key: string; volid: string }[]; isos: Iso[] }> {
        const g = await this.guest(ctx);
        if (g.type !== 'qemu') return { drives: [], isos: [] };
        const config = await this.pveCall(ctx, 'GET', `${this.base(g)}/config`);
        return { drives: cdromDrives(config), isos: await this.isoList(ctx, g) };
    }

    private async mediaSet(ctx: Ctx): Promise<{ ok: true }> {
        const g = await this.guest(ctx);
        if (g.type !== 'qemu') throw new BadRequest('only VMs have CD drives');
        const drive = check('cdromKey', ctx.body.drive);
        const volid = ctx.body.volid === '' || ctx.body.volid === null ? '' : check('isoVolid', ctx.body.volid);
        const config = await this.pveCall<Record<string, unknown>>(ctx, 'GET', `${this.base(g)}/config`);
        if (!cdromDrives(config).some((d) => d.key === drive)) throw new BadRequest('no such CD drive');
        if (volid !== '' && !(await this.isoList(ctx, g)).some((i) => i.volid === volid)) {
            throw new BadRequest('this ISO is not available');
        }
        const digest = isObject(config) && typeof config.digest === 'string' && /^[0-9a-f]{40,64}$/.test(config.digest) ? config.digest : undefined;
        await this.pveCall(ctx, 'PUT', `/nodes/${g.node}/qemu/${g.vmid}/config`, {
            [drive]: volid === '' ? 'none,media=cdrom' : `${volid},media=cdrom`,
            digest,
        });
        this.log(ctx, volid === '' ? 'iso.eject' : 'iso.mount', `${g.type}/${g.vmid}`, `${drive} ${volid}`.trim());
        return { ok: true };
    }

    // --- console -------------------------------------------------------------------------

    private async consoleOpen(ctx: Ctx): Promise<ConsoleTicket> {
        const session = ctx.session as OpenSession;
        const wait = this.limiter.hit(`console:${session.id}`, LIMITS.consolePerSession);
        if (wait) throw new HttpError(429, 'rate_limited', 'too many console starts', { 'Retry-After': String(wait) });
        const g = await this.guest(ctx);
        const kind = g.type === 'qemu' ? 'vnc' : 'term';
        const answer =
            kind === 'vnc'
                ? await this.pveCall(ctx, 'POST', `${this.base(g)}/vncproxy`, { websocket: 1 })
                : await this.pveCall(ctx, 'POST', `/nodes/${g.node}/lxc/${g.vmid}/termproxy`);
        if (!isObject(answer) || typeof answer.ticket !== 'string' || answer.ticket.length > 4096) {
            throw new HttpError(502, 'upstream', 'unexpected console answer');
        }
        const port = Number(answer.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(502, 'upstream', 'unexpected console port');
        const id = randomBytes(18).toString('base64url');
        this.consoles.add({
            id,
            sessionId: session.id,
            guest: g,
            kind,
            port,
            vncticket: answer.ticket,
            user: typeof answer.user === 'string' ? answer.user : session.meta.userid,
            createdAt: this.now(),
        });
        this.log(ctx, 'console.open', `${g.type}/${g.vmid}`, kind);
        return { id, kind, password: kind === 'vnc' ? answer.ticket : '' };
    }

    // --- tasks ---------------------------------------------------------------------------

    private async taskDetail(ctx: Ctx): Promise<{ task: ReturnType<typeof toTask>; log: string[] }> {
        let upid: string;
        try {
            upid = decodeURIComponent(ctx.params.upid ?? '');
        } catch {
            throw new BadRequest('invalid upid');
        }
        check('upid', upid);
        const parsed = parseUpid(upid);
        if (!parsed || !PATTERNS.node.test(parsed.node)) throw new BadRequest('invalid upid');
        const guests = await this.visibleGuests(ctx);
        if (!/^[0-9]+$/.test(parsed.id) || !guests.some((g) => g.vmid === Number(parsed.id))) {
            throw new HttpError(404, 'not_found', 'task not found');
        }
        const [status, log] = await Promise.all([
            this.pveCall(ctx, 'GET', `/nodes/${parsed.node}/tasks/${upid}/status`),
            this.pveCall<unknown[]>(ctx, 'GET', `/nodes/${parsed.node}/tasks/${upid}/log`, { start: 0, limit: 500 }),
        ]);
        const lines = (Array.isArray(log) ? log : [])
            .filter(isObject)
            .map((l) => (typeof l.t === 'string' ? l.t.slice(0, 1000) : ''));
        // The status endpoint says running/stopped and puts the result in exitstatus.
        const st = isObject(status) ? status : {};
        const stopped = st.status === 'stopped';
        const task = toTask({
            ...st,
            upid,
            status: stopped ? (typeof st.exitstatus === 'string' ? st.exitstatus : 'unknown') : 'running',
            endtime: stopped ? (typeof st.endtime === 'number' ? st.endtime : 1) : 0,
        });
        return { task, log: lines };
    }
}
