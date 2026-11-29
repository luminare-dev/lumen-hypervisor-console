// Settings from environment variables (docs/configuration.md). Everything is checked once at
// start; a bad value stops the server with a list of every problem.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type GuestScope = 'pool' | 'all';
export type Feature = 'console' | 'snapshots' | 'backups' | 'restore' | 'iso';
export const FEATURES: readonly Feature[] = ['console', 'snapshots', 'backups', 'restore', 'iso'];

export interface Config {
    listenHost: string;
    listenPort: number;
    publicUrl: URL;
    publicOrigin: string;
    secureCookies: boolean;
    trustProxy: boolean;
    pveUrl: URL;
    pveCa: string | null;
    pveFingerprints: string[];
    pveTimeoutMs: number;
    realms: string[] | null;
    guestScope: GuestScope;
    pools: string[] | null;
    backupStorages: string[] | null;
    isoStorages: string[] | null;
    features: Set<Feature>;
    sessionIdleMs: number;
    sessionMaxMs: number;
    ticketRenewMs: number;
    loginAttemptsPerIp: number;
    auditLog: string;
    webDir: string;
}

export class ConfigError extends Error {
    readonly problems: string[];
    constructor(problems: string[]) {
        super(`invalid configuration:\n  ${problems.join('\n  ')}`);
        this.problems = problems;
    }
}

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const NAME = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): Config {
    const problems: string[] = [];
    const get = (key: string, fallback = ''): string => (env[key] ?? fallback).trim();

    const int = (key: string, fallback: number, min: number, max: number): number => {
        const raw = get(key);
        if (raw === '') return fallback;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < min || value > max) {
            problems.push(`${key} must be a whole number from ${min} to ${max}`);
            return fallback;
        }
        return value;
    };
    const bool = (key: string, fallback: boolean): boolean => {
        const raw = get(key).toLowerCase();
        if (raw === '') return fallback;
        if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
        if (['0', 'false', 'no', 'off'].includes(raw)) return false;
        problems.push(`${key} must be true or false`);
        return fallback;
    };
    const list = (key: string): string[] | null => {
        const raw = get(key);
        if (raw === '') return null;
        const items = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
        for (const item of items) if (!NAME.test(item)) problems.push(`${key}: "${item}" is not a valid name`);
        return items;
    };
    const url = (key: string): URL | null => {
        const raw = get(key);
        if (raw === '') {
            problems.push(`${key} is required`);
            return null;
        }
        try {
            const parsed = new URL(raw);
            if (parsed.username || parsed.password || parsed.search || parsed.hash) {
                problems.push(`${key} must not contain credentials, a query or a fragment`);
            }
            return parsed;
        } catch {
            problems.push(`${key} is not a valid URL`);
            return null;
        }
    };

    const listen = get('LUMEN_LISTEN', '127.0.0.1:8080');
    const match = /^(.*):(\d{1,5})$/.exec(listen);
    let listenHost = '127.0.0.1';
    let listenPort = 8080;
    if (!match || Number(match[2]) > 65535) problems.push('LUMEN_LISTEN must look like host:port');
    else {
        listenHost = (match[1] ?? '').replace(/^\[|\]$/g, '');
        listenPort = Number(match[2]);
    }

    const publicUrl = url('LUMEN_PUBLIC_URL');
    if (publicUrl && !['https:', 'http:'].includes(publicUrl.protocol)) problems.push('LUMEN_PUBLIC_URL must be http(s)');
    const devHttp = bool('LUMEN_DEV_ALLOW_HTTP', false);
    if (publicUrl && publicUrl.protocol === 'http:' && !devHttp) {
        problems.push('LUMEN_PUBLIC_URL must be https (set LUMEN_DEV_ALLOW_HTTP=true only for local tests)');
    }

    const pveUrl = url('PVE_URL');
    if (pveUrl) {
        if (pveUrl.protocol === 'http:' && !devHttp) problems.push('PVE_URL must be https');
        else if (!['https:', 'http:'].includes(pveUrl.protocol)) problems.push('PVE_URL must be https');
        if (pveUrl.pathname !== '/' && pveUrl.pathname !== '') problems.push('PVE_URL must not have a path');
    }

    let pveCa: string | null = null;
    const caFile = get('PVE_CA_FILE');
    if (caFile !== '') {
        try {
            pveCa = readFileSync(caFile, 'utf8');
            if (!pveCa.includes('BEGIN CERTIFICATE')) problems.push('PVE_CA_FILE holds no PEM certificate');
        } catch {
            problems.push(`PVE_CA_FILE cannot be read: ${caFile}`);
        }
    }
    const pveFingerprints = get('PVE_FINGERPRINT')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s !== '');
    for (const fp of pveFingerprints) {
        if (!FINGERPRINT.test(fp)) problems.push(`PVE_FINGERPRINT "${fp}" is not a SHA-256 fingerprint (AA:BB:...)`);
    }

    const scope = get('LUMEN_GUEST_SCOPE', 'pool');
    if (scope !== 'pool' && scope !== 'all') problems.push('LUMEN_GUEST_SCOPE must be pool or all');

    const features = new Set<Feature>();
    const rawFeatures = get('LUMEN_FEATURES', FEATURES.join(','));
    for (const item of rawFeatures.split(',').map((s) => s.trim()).filter((s) => s !== '')) {
        if ((FEATURES as readonly string[]).includes(item)) features.add(item as Feature);
        else problems.push(`LUMEN_FEATURES: unknown feature "${item}"`);
    }
    if (features.has('restore') && !features.has('backups')) problems.push('LUMEN_FEATURES: restore needs backups');

    const config: Config = {
        listenHost,
        listenPort,
        publicUrl: publicUrl ?? new URL('https://invalid.invalid'),
        publicOrigin: publicUrl?.origin ?? '',
        secureCookies: publicUrl?.protocol === 'https:',
        trustProxy: bool('LUMEN_TRUST_PROXY', false),
        pveUrl: pveUrl ?? new URL('https://invalid.invalid'),
        pveCa,
        pveFingerprints,
        pveTimeoutMs: int('PVE_TIMEOUT_SECONDS', 20, 2, 120) * 1000,
        realms: list('LUMEN_REALMS'),
        guestScope: scope === 'all' ? 'all' : 'pool',
        pools: list('LUMEN_POOLS'),
        backupStorages: list('LUMEN_BACKUP_STORAGES'),
        isoStorages: list('LUMEN_ISO_STORAGES'),
        features,
        sessionIdleMs: int('LUMEN_SESSION_IDLE_MINUTES', 30, 5, 240) * 60_000,
        sessionMaxMs: int('LUMEN_SESSION_MAX_HOURS', 12, 1, 72) * 3_600_000,
        ticketRenewMs: int('LUMEN_TICKET_RENEW_SECONDS', 900, 5, 5400) * 1000,
        loginAttemptsPerIp: int('LUMEN_LOGIN_ATTEMPTS_PER_IP', 20, 1, 10000),
        auditLog: get('LUMEN_AUDIT_LOG', '-'),
        webDir: resolve(get('LUMEN_WEB_DIR', 'web/dist')),
    };
    if (problems.length > 0) throw new ConfigError(problems);
    return config;
}
