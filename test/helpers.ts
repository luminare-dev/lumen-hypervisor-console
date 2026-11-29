// Test helpers: a mock PVE plus a console server on random ports, and a tiny cookie-keeping client.

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Audit } from '../src/server/audit.ts';
import { loadConfig } from '../src/server/config.ts';
import type { App } from '../src/server/app.ts';
import { createConsoleServer } from '../src/server/main.ts';
import { startMock } from '../mock/pve-mock.ts';
import type { MockPve } from '../mock/pve-mock.ts';

export interface Harness {
    mock: MockPve;
    app: App;
    base: string;
    audit: string[];
    close(): Promise<void>;
}

export async function startHarness(env: Record<string, string> = {}, mockOpts: { cert?: string; key?: string; ticketTtlSeconds?: number } = {}): Promise<Harness> {
    const { mock, server: mockServer, url } = await startMock({ taskMs: 50, ...mockOpts });
    const audit: string[] = [];
    // The public URL must be known before listening; reserve a port first.
    const probe = await listenFree();
    const config = loadConfig({
        LUMEN_PUBLIC_URL: `http://127.0.0.1:${probe}`,
        LUMEN_DEV_ALLOW_HTTP: 'true',
        PVE_URL: url,
        LUMEN_WEB_DIR: '/nonexistent',
        LUMEN_LOGIN_ATTEMPTS_PER_IP: '1000',
        ...env,
    });
    const { server, app } = createConsoleServer(config, new Audit((line) => audit.push(line)));
    await new Promise<void>((resolve) => server.listen(probe, '127.0.0.1', resolve));
    return {
        mock,
        app,
        base: `http://127.0.0.1:${probe}`,
        audit,
        async close() {
            app.close();
            server.closeAllConnections();
            mockServer.closeAllConnections();
            await Promise.all([close(server), close(mockServer)]);
        },
    };
}

function close(server: Server): Promise<void> {
    return new Promise((resolve) => server.close(() => resolve()));
}

async function listenFree(): Promise<number> {
    const { createServer } = await import('node:net');
    return new Promise((resolve) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => {
            const port = (s.address() as AddressInfo).port;
            s.close(() => resolve(port));
        });
    });
}

export class Client {
    readonly base: string;
    cookies = new Map<string, string>();
    csrf = '';
    origin: string;

    constructor(base: string) {
        this.base = base;
        this.origin = base;
    }

    cookieHeader(): string {
        return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; headers: Headers }> {
        const h: Record<string, string> = { ...headers };
        if (this.cookies.size) h.Cookie = this.cookieHeader();
        if (method !== 'GET') {
            if (this.origin) h.Origin = this.origin;
            if (this.csrf && !('X-CSRF-Token' in h)) h['X-CSRF-Token'] = this.csrf;
        }
        if (body !== undefined) h['Content-Type'] = 'application/json';
        const res = await fetch(this.base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        for (const c of res.headers.getSetCookie()) {
            const [pair = ''] = c.split(';');
            const i = pair.indexOf('=');
            const name = pair.slice(0, i);
            const value = pair.slice(i + 1);
            if (value === '' || /Max-Age=0/.test(c)) this.cookies.delete(name);
            else this.cookies.set(name, value);
        }
        const text = await res.text();
        let json: any = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = text;
        }
        return { status: res.status, json, headers: res.headers };
    }

    async login(username: string, password: string, realm: string) {
        const r = await this.req('POST', '/api/login', { username, password, realm });
        if (r.status === 200 && r.json.status === 'ok') this.csrf = r.json.session.csrf;
        return r;
    }
}

export async function waitFor(fn: () => Promise<boolean> | boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await fn()) return;
        await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('timed out');
}
