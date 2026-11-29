// Calls to the console's own API. The session cookie is HttpOnly; the CSRF token from the
// session answer goes into X-CSRF-Token on every write. Nothing is kept in localStorage.

import type { ApiError as ApiErrorBody, SessionInfo } from '../../src/shared/api.ts';

export type Session = SessionInfo & { features: string[]; scope: string };

export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

let csrf = '';

export function setCsrf(token: string): void {
    csrf = token;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
        res = await fetch(path, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            credentials: 'same-origin',
            cache: 'no-store',
        });
    } catch {
        throw new ApiError(0, 'network', 'network');
    }
    const text = await res.text();
    let json: unknown = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    if (!res.ok) {
        const b = (json ?? {}) as Partial<ApiErrorBody>;
        const err = new ApiError(res.status, b.error ?? 'upstream', b.message ?? res.statusText);
        if (res.status === 401 && !path.startsWith('/api/login')) window.dispatchEvent(new CustomEvent('lumen:logged-out'));
        throw err;
    }
    return json as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => api<T>('POST', path, body);
export const del = <T>(path: string, body: unknown = {}) => api<T>('DELETE', path, body);

export function consoleSocketUrl(id: string): string {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${window.location.host}/api/console/${encodeURIComponent(id)}`;
}
