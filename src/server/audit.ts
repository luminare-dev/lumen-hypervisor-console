// Audit log: one JSON line per security-relevant event (logins, every write, console opens,
// denials). Never contains passwords, tickets, TOTP codes or cookies.

import { appendFileSync } from 'node:fs';

export interface AuditEvent {
    action: string;
    result: 'ok' | 'fail' | 'denied' | 'error' | 'limited';
    user?: string;
    ip?: string;
    target?: string;
    detail?: string;
}

export type AuditSink = (line: string) => void;

export function fileSink(path: string): AuditSink {
    if (path === '-') return (line) => process.stdout.write(`${line}\n`);
    if (path === 'off') return () => {};
    return (line) => appendFileSync(path, `${line}\n`, { mode: 0o600 });
}

export class Audit {
    private readonly sink: AuditSink;
    constructor(sink: AuditSink) {
        this.sink = sink;
    }

    log(event: AuditEvent): void {
        const clean: Record<string, string> = { ts: new Date().toISOString(), kind: 'audit' };
        for (const [k, v] of Object.entries(event)) {
            if (typeof v === 'string' && v !== '') clean[k] = v.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, 300);
        }
        try {
            this.sink(JSON.stringify(clean));
        } catch (err) {
            process.stderr.write(`audit log write failed: ${(err as Error).message}\n`);
        }
    }
}
