// Small HTTP helpers: security headers, JSON in and out, static files of the web app.

import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { ApiError } from '../shared/api.ts';

export class HttpError extends Error {
    readonly status: number;
    readonly code: ApiError['error'];
    readonly headers: Record<string, string>;
    constructor(status: number, code: ApiError['error'], message: string, headers: Record<string, string> = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.headers = headers;
    }
}

export const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    // xterm.js and the token stylesheet add <style> elements at run time.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(res: ServerResponse, hsts: boolean): void {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    if (hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(text),
        ...headers,
    });
    res.end(text);
}

export function sendError(res: ServerResponse, err: HttpError): void {
    const body: ApiError = { error: err.code, message: err.message };
    sendJson(res, err.status, body, err.headers);
}

export async function readJson(req: IncomingMessage, limit = 16 * 1024): Promise<Record<string, unknown>> {
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    const length = Number(req.headers['content-length'] ?? '0');
    if (length === 0 && type !== 'application/json') return {};
    if (type !== 'application/json') throw new HttpError(415, 'bad_request', 'send JSON');
    if (length > limit) throw new HttpError(413, 'bad_request', 'request too large');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > limit) throw new HttpError(413, 'bad_request', 'request too large');
        chunks.push(chunk as Buffer);
    }
    if (size === 0) return {};
    try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
        return parsed as Record<string, unknown>;
    } catch {
        throw new HttpError(400, 'bad_request', 'invalid JSON');
    }
}

const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.txt': 'text/plain; charset=utf-8',
};

/** Serves the built web app; unknown paths get index.html (client-side routes). */
export function serveStatic(webDir: string, urlPath: string, res: ServerResponse, head: boolean): void {
    let rel: string;
    try {
        rel = decodeURIComponent(urlPath);
    } catch {
        throw new HttpError(400, 'bad_request', 'bad path');
    }
    const root = normalize(webDir + sep);
    let file = normalize(join(root, rel));
    if (!file.startsWith(root)) throw new HttpError(404, 'not_found', 'not found');
    let stat = tryStat(file);
    if (!stat || !stat.isFile()) {
        if (extname(rel) !== '' && rel.startsWith('/assets/')) throw new HttpError(404, 'not_found', 'not found');
        file = join(root, 'index.html');
        stat = tryStat(file);
        if (!stat) throw new HttpError(503, 'not_found', 'web app not built (npm run build)');
    }
    const immutable = rel.startsWith('/assets/');
    res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (head) {
        res.end();
        return;
    }
    createReadStream(file).pipe(res);
}

function tryStat(path: string) {
    try {
        return statSync(path);
    } catch {
        return null;
    }
}

/** Client address: the socket peer, or the last X-Forwarded-For hop when a proxy is trusted. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
    if (trustProxy) {
        const xff = req.headers['x-forwarded-for'];
        const value = Array.isArray(xff) ? xff.join(',') : xff;
        const last = value?.split(',').map((s) => s.trim()).filter((s) => s !== '').pop();
        if (last && /^[0-9a-fA-F:.]{2,45}$/.test(last)) return last;
    }
    return req.socket.remoteAddress ?? 'unknown';
}
