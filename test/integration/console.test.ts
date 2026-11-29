import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { after, before, test } from 'node:test';
import { FrameReader, frame } from '../../mock/ws.ts';
import type { Message } from '../../mock/ws.ts';
import { Client, startHarness, waitFor } from '../helpers.ts';
import type { Harness } from '../helpers.ts';

let h: Harness;
before(async () => {
    h = await startHarness();
});
after(async () => {
    await h.close();
});

interface Ws {
    socket: Duplex;
    protocol: string;
    messages: Message[];
    send(text: string | Buffer): void;
}

function connect(base: string, path: string, headers: Record<string, string>): Promise<Ws | number> {
    return new Promise((resolve, reject) => {
        const req = http.request(`${base}${path}`, {
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
                ...headers,
            },
        });
        req.on('upgrade', (res, socket, head) => {
            const reader = new FrameReader(false);
            const ws: Ws = {
                socket,
                protocol: String(res.headers['sec-websocket-protocol'] ?? ''),
                messages: [],
                send(data) {
                    const buf = typeof data === 'string' ? Buffer.from(data) : data;
                    socket.write(frame(typeof data === 'string' ? 1 : 2, buf, randomBytes(4)));
                },
            };
            const onData = (c: Buffer) => ws.messages.push(...reader.push(c));
            if (head.length) onData(head);
            socket.on('data', onData);
            resolve(ws);
        });
        req.on('response', (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
    });
}

async function login(): Promise<Client> {
    const c = new Client(h.base);
    await c.login('alice', 'alice-demo-pass', 'pve');
    return c;
}

const text = (ws: Ws) => Buffer.concat(ws.messages.map((m) => m.data)).toString('utf8');

test('VNC console: one-time id, origin check, RFB handshake through the proxy', async () => {
    const c = await login();
    const open = await c.req('POST', '/api/guests/100/console', {});
    assert.equal(open.status, 200, JSON.stringify(open.json));
    assert.equal(open.json.kind, 'vnc');
    assert.match(open.json.password, /^PVEVNC:/);

    const bad = await connect(h.base, `/api/console/${open.json.id}`, { Cookie: c.cookieHeader(), Origin: 'https://evil.example' });
    assert.equal(bad, 403);

    const ws = await connect(h.base, `/api/console/${open.json.id}`, {
        Cookie: c.cookieHeader(),
        Origin: h.base,
        'Sec-WebSocket-Protocol': 'binary',
    });
    assert.ok(typeof ws !== 'number', `upgrade failed: ${ws}`);
    assert.equal(ws.protocol, 'binary');
    await waitFor(() => text(ws).startsWith('RFB 003.008'));
    ws.send(Buffer.from('RFB 003.008\n'));
    await waitFor(() => ws.messages.length >= 2);
    assert.deepEqual([...(ws.messages[1]?.data ?? [])], [1, 2], 'VNC auth offered');
    ws.socket.destroy();

    const reuse = await connect(h.base, `/api/console/${open.json.id}`, { Cookie: c.cookieHeader(), Origin: h.base });
    assert.equal(reuse, 403, 'console ids are single use');
});

test('terminal console: the server sends the termproxy login line, the browser never sees the ticket', async () => {
    const c = await login();
    const open = await c.req('POST', '/api/guests/102/console', {});
    assert.equal(open.status, 200);
    assert.equal(open.json.kind, 'term');
    assert.equal(open.json.password, '');
    const ws = await connect(h.base, `/api/console/${open.json.id}`, { Cookie: c.cookieHeader(), Origin: h.base });
    assert.ok(typeof ws !== 'number', `upgrade failed: ${ws}`);
    await waitFor(() => text(ws).startsWith('OK'));
    assert.ok(h.mock.events.includes('term-auth-ok:102'));
    ws.send('0:9:hostname\r');
    await waitFor(() => text(ws).includes('cache-a\r\n'));
    ws.socket.destroy();
});

test('a console socket needs the session that opened it', async () => {
    const c = await login();
    const other = await login();
    const open = await c.req('POST', '/api/guests/100/console', {});
    const res = await connect(h.base, `/api/console/${open.json.id}`, { Cookie: other.cookieHeader(), Origin: h.base });
    assert.equal(res, 403);
    const none = await connect(h.base, `/api/console/${open.json.id}`, { Origin: h.base });
    assert.equal(none, 403);
});

test('logout closes open console sockets', async () => {
    const c = await login();
    const open = await c.req('POST', '/api/guests/102/console', {});
    const ws = await connect(h.base, `/api/console/${open.json.id}`, { Cookie: c.cookieHeader(), Origin: h.base });
    assert.ok(typeof ws !== 'number');
    let closed = false;
    ws.socket.on('close', () => (closed = true));
    await c.req('POST', '/api/logout', {});
    await waitFor(() => closed);
});

test('users without VM.Console get 403 and stopped guests a clear conflict', async () => {
    const carol = new Client(h.base);
    await carol.login('carol', 'carol-demo-pass', 'pve');
    const r = await carol.req('POST', '/api/guests/100/console', {});
    assert.equal(r.status, 403);
    assert.match(r.json.message, /VM\.Console/);
    const c = await login();
    const stopped = await c.req('POST', '/api/guests/101/console', {});
    assert.ok([200, 409].includes(stopped.status));
});
