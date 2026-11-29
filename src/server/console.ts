// Console sockets. The browser opens wss://<console>/api/console/<id>; this server checks the
// origin, the session cookie and the one-time console id, then opens PVE's vncwebsocket with the
// user's own ticket and pipes the two sockets together. The VNC/termproxy ticket is used once and
// expires after 30 seconds; for terminals the login line is sent by this server, so the browser
// never gets the termproxy ticket.

import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Guest } from '../shared/api.ts';
import type { App } from './app.ts';
import { PveError } from './pve.ts';

export interface ConsoleEntry {
    id: string;
    sessionId: string;
    guest: Guest;
    kind: 'vnc' | 'term';
    port: number;
    vncticket: string;
    user: string;
    createdAt: number;
}

const TTL_MS = 30_000;
const PATH = /^\/api\/console\/([A-Za-z0-9_-]{24})$/;

/** A masked client-to-server text frame (RFC 6455), used for the termproxy login line. */
export function maskedTextFrame(text: string): Buffer {
    const payload = Buffer.from(text, 'utf8');
    const mask = randomBytes(4);
    let header: Buffer;
    if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
    else if (payload.length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
    } else throw new Error('frame too large');
    const body = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) body[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    return Buffer.concat([header, mask, body]);
}

function refuse(socket: Duplex, status: number, reason: string): void {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export class ConsoleBroker {
    private readonly app: App;
    private readonly pending = new Map<string, ConsoleEntry>();
    private readonly open = new Map<string, Set<Duplex>>();

    constructor(app: App) {
        this.app = app;
    }

    add(entry: ConsoleEntry): void {
        this.pending.set(entry.id, entry);
    }

    get openCount(): number {
        let n = 0;
        for (const s of this.open.values()) n += s.size;
        return n;
    }

    sweep(now = Date.now()): void {
        for (const [id, e] of this.pending) if (now - e.createdAt > TTL_MS) this.pending.delete(id);
    }

    endSession(sessionId: string): void {
        for (const [id, e] of this.pending) if (e.sessionId === sessionId) this.pending.delete(id);
        for (const s of this.open.get(sessionId) ?? []) s.destroy();
        this.open.delete(sessionId);
    }

    closeAll(): void {
        for (const set of this.open.values()) for (const s of set) s.destroy();
        this.open.clear();
        this.pending.clear();
    }

    private track(sessionId: string, ...sockets: Duplex[]): void {
        let set = this.open.get(sessionId);
        if (!set) {
            set = new Set();
            this.open.set(sessionId, set);
        }
        for (const s of sockets) {
            set.add(s);
            s.once('close', () => set?.delete(s));
        }
    }

    async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
        const app = this.app;
        const ip = req.socket.remoteAddress ?? 'unknown';
        const path = (req.url ?? '').split('?')[0] ?? '';
        const m = PATH.exec(path);
        const key = req.headers['sec-websocket-key'];
        if (!m || req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
            refuse(socket, 400, 'Bad Request');
            return;
        }
        // Cross-site WebSocket hijacking: browsers always send Origin on WebSocket requests.
        if (req.headers.origin !== app.config.publicOrigin) {
            app.audit.log({ action: 'console.connect', result: 'denied', ip, detail: 'bad origin' });
            refuse(socket, 403, 'Forbidden');
            return;
        }
        const session = await app.openSession(req);
        const entry = this.pending.get(m[1] ?? '');
        if (!session || !entry || entry.sessionId !== session.id || Date.now() - entry.createdAt > TTL_MS) {
            app.audit.log({ action: 'console.connect', result: 'denied', ip, user: session?.meta.userid, detail: 'no valid console id' });
            refuse(socket, 403, 'Forbidden');
            return;
        }
        this.pending.delete(entry.id); // one use only

        const protoHeader = req.headers['sec-websocket-protocol'];
        const protocols = typeof protoHeader === 'string' ? protoHeader.split(',').map((p) => p.trim()) : [];
        const wsHeaders: Record<string, string> = { 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' };
        if (protocols.includes('binary')) wsHeaders['Sec-WebSocket-Protocol'] = 'binary';

        const g = entry.guest;
        let upstream;
        try {
            upstream = await app.pve.upgrade(
                `/nodes/${g.node}/${g.type}/${g.vmid}/vncwebsocket`,
                { port: entry.port, vncticket: entry.vncticket },
                { ticket: session.secret.ticket },
                wsHeaders,
            );
        } catch (err) {
            const status = err instanceof PveError ? err.status : 502;
            app.audit.log({ action: 'console.connect', result: 'error', ip, user: session.meta.userid, target: `${g.type}/${g.vmid}`, detail: (err as Error).message });
            refuse(socket, status === 403 ? 403 : 502, status === 403 ? 'Forbidden' : 'Bad Gateway');
            return;
        }
        const { response, socket: up, head: upHead } = upstream;
        const accept = response.headers['sec-websocket-accept'];
        if (typeof accept !== 'string') {
            up.destroy();
            refuse(socket, 502, 'Bad Gateway');
            return;
        }
        const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`];
        const chosen = response.headers['sec-websocket-protocol'];
        if (chosen === 'binary') lines.push('Sec-WebSocket-Protocol: binary');
        socket.write(`${lines.join('\r\n')}\r\n\r\n`);

        if (entry.kind === 'term') up.write(maskedTextFrame(`${entry.user}:${entry.vncticket}\n`));
        if (upHead.length > 0) socket.write(upHead);
        if (head.length > 0) up.write(head);

        // Keep the session alive while the console is used.
        let lastTouch = Date.now();
        socket.on('data', () => {
            const now = Date.now();
            if (now - lastTouch > 30_000) {
                lastTouch = now;
                app.store.open(app.sessionCookie(req, 'sid'), 'session', true);
            }
        });
        socket.pipe(up);
        up.pipe(socket);
        const close = () => {
            socket.destroy();
            up.destroy();
        };
        socket.on('error', close);
        up.on('error', close);
        socket.on('close', close);
        up.on('close', close);
        this.track(session.id, socket, up);
        app.audit.log({ action: 'console.connect', result: 'ok', ip, user: session.meta.userid, target: `${g.type}/${g.vmid}`, detail: entry.kind });
    }
}
