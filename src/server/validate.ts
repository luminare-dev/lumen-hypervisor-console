// Input checks for everything that reaches a PVE path or parameter. Values that fail are
// rejected with 400 before any request to PVE is made.

export class BadRequest extends Error {}

export const PATTERNS = {
    node: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
    vmid: /^[1-9][0-9]{2,8}$/,
    type: /^(?:qemu|lxc)$/,
    // PVE's snapshot names: a letter, then letters, digits, _ or -, at most 40 characters.
    snapshot: /^[A-Za-z][A-Za-z0-9_-]{1,39}$/,
    storage: /^[A-Za-z][A-Za-z0-9._-]{0,63}$/,
    // A PVE user id: name@realm; the name has no whitespace, ':' or '/'.
    userid: /^[^\s:/@]{1,64}@[A-Za-z][A-Za-z0-9._-]{0,31}$/,
    username: /^[^\s:/@]{1,64}$/,
    realm: /^[A-Za-z][A-Za-z0-9._-]{0,31}$/,
    upid: /^UPID:[A-Za-z0-9.-]{1,63}:[0-9A-F]{8}:[0-9A-F]{8,16}:[0-9A-F]{8}:[A-Za-z0-9_-]{1,32}:[A-Za-z0-9._-]{0,64}:[^\s:/@]{1,64}@[A-Za-z][A-Za-z0-9._-]{0,31}(?:![A-Za-z0-9._-]{1,64})?:$/,
    // storage:content/file; only the volume ids PVE lists are ever used.
    isoVolid: /^[A-Za-z][A-Za-z0-9._-]{0,63}:iso\/[A-Za-z0-9][A-Za-z0-9._+-]{0,200}\.(?:iso|img)$/,
    backupVolid:
        /^[A-Za-z][A-Za-z0-9._-]{0,63}:(?:backup\/vzdump-(?:qemu|lxc|openvz)-[0-9]{3,9}-[0-9_-]{19}\.[a-z0-9.]{2,16}|backup\/(?:vm|ct)\/[0-9]{3,9}\/[0-9TZ:-]{20})$/,
    cdromKey: /^(?:ide[0-3]|sata[0-5]|scsi(?:[0-9]|[1-2][0-9]|30))$/,
    timeframe: /^(?:hour|day|week|month|year)$/,
    lang: /^(?:en|de)$/,
} as const;

export type PatternName = keyof typeof PATTERNS;

export function check(name: PatternName, value: unknown): string {
    if (typeof value !== 'string' || !PATTERNS[name].test(value)) throw new BadRequest(`invalid ${name}`);
    return value;
}

export function vmid(value: unknown): number {
    const text = typeof value === 'number' ? String(value) : value;
    return Number(check('vmid', text));
}

export function text(value: unknown, max: number, field: string): string {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string' || value.length > max) throw new BadRequest(`invalid ${field}`);
    // No control characters except newline and tab.
    if (/[\u0000-\u0008\u000B-\u001F\u007F]/.test(value)) throw new BadRequest(`invalid ${field}`);
    return value;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
        throw new BadRequest(`invalid ${field}`);
    }
    return value as T;
}

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
