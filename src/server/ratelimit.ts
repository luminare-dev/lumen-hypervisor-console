// Fixed-window counters in memory (one process; see docs/security.md).

export interface Limit {
    max: number;
    windowMs: number;
}

export const LIMITS = {
    loginPerIp: { max: 20, windowMs: 15 * 60_000 },
    loginFailPerUser: { max: 6, windowMs: 15 * 60_000 },
    tfaPerSession: { max: 5, windowMs: 5 * 60_000 },
    apiPerSession: { max: 600, windowMs: 60_000 },
    writePerSession: { max: 30, windowMs: 60_000 },
    consolePerSession: { max: 12, windowMs: 60_000 },
    publicPerIp: { max: 120, windowMs: 60_000 },
} as const satisfies Record<string, Limit>;

export class RateLimiter {
    private readonly windows = new Map<string, { count: number; resetAt: number }>();
    private readonly now: () => number;

    constructor(now: () => number = Date.now) {
        this.now = now;
    }

    /** Counts one hit. Returns 0 when allowed, otherwise the seconds until the window resets. */
    hit(key: string, limit: Limit): number {
        const now = this.now();
        let w = this.windows.get(key);
        if (!w || now >= w.resetAt) {
            w = { count: 0, resetAt: now + limit.windowMs };
            this.windows.set(key, w);
        }
        w.count += 1;
        return w.count > limit.max ? Math.max(1, Math.ceil((w.resetAt - now) / 1000)) : 0;
    }

    /** Like hit() but does not count; for checking a lock before trying. */
    blocked(key: string, limit: Limit): number {
        const w = this.windows.get(key);
        const now = this.now();
        if (!w || now >= w.resetAt || w.count < limit.max) return 0;
        return Math.max(1, Math.ceil((w.resetAt - now) / 1000));
    }

    reset(key: string): void {
        this.windows.delete(key);
    }

    sweep(): void {
        const now = this.now();
        for (const [key, w] of this.windows) if (now >= w.resetAt) this.windows.delete(key);
    }
}
