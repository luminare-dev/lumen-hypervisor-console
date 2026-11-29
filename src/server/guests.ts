// Which guests a user sees, and what they may do with each. PVE is the source of truth:
// /cluster/resources already lists only guests the user has VM.Audit on; this module narrows that
// list to pool members (LUMEN_GUEST_SCOPE=pool, optionally LUMEN_POOLS) and turns PVE's
// permission answer into the capability flags the web app shows.

import type { Caps, Guest, GuestType, Hardware, Task } from '../shared/api.ts';
import { PATTERNS, isObject } from './validate.ts';

export interface ScopeOptions {
    scope: 'pool' | 'all';
    pools: string[] | null;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Parses one /cluster/resources entry; returns null for anything that is not a usable guest. */
export function toGuest(entry: unknown): Guest | null {
    if (!isObject(entry)) return null;
    const type = entry.type;
    if (type !== 'qemu' && type !== 'lxc') return null;
    const vmid = entry.vmid;
    if (typeof vmid !== 'number' || !PATTERNS.vmid.test(String(vmid))) return null;
    const node = str(entry.node);
    if (!PATTERNS.node.test(node)) return null;
    if (entry.template === 1 || entry.template === true) return null;
    return {
        vmid,
        type: type as GuestType,
        node,
        name: str(entry.name) || `${type === 'qemu' ? 'VM' : 'CT'} ${vmid}`,
        status: str(entry.status) || 'unknown',
        pool: str(entry.pool),
        cpu: num(entry.cpu),
        maxcpu: num(entry.maxcpu),
        mem: num(entry.mem),
        maxmem: num(entry.maxmem),
        disk: num(entry.disk),
        maxdisk: num(entry.maxdisk),
        uptime: num(entry.uptime),
        tags: str(entry.tags)
            .split(/[;, ]+/)
            .filter((t) => t !== ''),
        lock: str(entry.lock),
    };
}

export function filterGuests(resources: unknown, opts: ScopeOptions): Guest[] {
    if (!Array.isArray(resources)) return [];
    const out: Guest[] = [];
    const seen = new Set<number>();
    for (const entry of resources) {
        const g = toGuest(entry);
        if (!g || seen.has(g.vmid)) continue;
        if (opts.scope === 'pool') {
            if (g.pool === '') continue;
            if (opts.pools && !opts.pools.includes(g.pool)) continue;
        }
        seen.add(g.vmid);
        out.push(g);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.vmid - b.vmid);
}

export const NO_CAPS: Caps = {
    audit: false,
    power: false,
    console: false,
    snapshot: false,
    rollback: false,
    backup: false,
    cdrom: false,
};

/**
 * Reads GET /access/permissions?path=/vms/<id>. PVE answers with `{ "<path>": { "<priv>": 1 } }`,
 * already including privileges inherited through pools and parent paths.
 */
export function capsFromPermissions(answer: unknown, vmid: number): Caps {
    if (!isObject(answer)) return { ...NO_CAPS };
    const privs = answer[`/vms/${vmid}`];
    if (!isObject(privs)) return { ...NO_CAPS };
    const has = (p: string) => privs[p] === 1 || privs[p] === true;
    return {
        audit: has('VM.Audit'),
        power: has('VM.PowerMgmt'),
        console: has('VM.Console'),
        snapshot: has('VM.Snapshot'),
        rollback: has('VM.Snapshot.Rollback'),
        backup: has('VM.Backup'),
        cdrom: has('VM.Config.CDROM'),
    };
}

// --------------------------------------------------------------------------------------------
// Guest config -> read-only hardware view
// --------------------------------------------------------------------------------------------

/** Splits "local-lvm:vm-100-disk-0,size=32G,iothread=1" into the volume and its options. */
export function propertyString(value: string): { first: string; opts: Record<string, string> } {
    const parts = value.split(',');
    const opts: Record<string, string> = {};
    let first = '';
    parts.forEach((part, i) => {
        const eq = part.indexOf('=');
        if (eq < 0) {
            if (i === 0) first = part;
            else opts[part] = '1';
        } else opts[part.slice(0, eq)] = part.slice(eq + 1);
    });
    return { first, opts };
}

const DISK_KEY = /^(?:ide|sata|scsi|virtio|efidisk|tpmstate|rootfs|mp|unused)[0-9]*$/;
const NET_KEY = /^net[0-9]+$/;

export function hardwareFromConfig(config: unknown, type: GuestType): Hardware {
    const c = isObject(config) ? config : {};
    const s = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : typeof c[k] === 'number' ? String(c[k]) : '');
    const n = (k: string) => {
        const v = Number(s(k));
        return Number.isFinite(v) && s(k) !== '' ? v : null;
    };
    const disks: Hardware['disks'] = [];
    const nets: Hardware['nets'] = [];
    for (const key of Object.keys(c).sort()) {
        const value = s(key);
        if (DISK_KEY.test(key)) {
            const { first, opts } = propertyString(value);
            const media = opts.media === 'cdrom' ? 'cdrom' : key.startsWith('unused') ? 'unused' : 'disk';
            disks.push({
                key,
                storage: first === 'none' ? '' : first.split(':')[0] ?? '',
                size: opts.size ?? '',
                media,
            });
        } else if (NET_KEY.test(key)) {
            const { first, opts } = propertyString(value);
            if (type === 'qemu') {
                const [model = '', mac = ''] = first.split('=');
                nets.push({ key, model, mac, bridge: opts.bridge ?? '', firewall: opts.firewall === '1', ip: '' });
            } else {
                const all = { ...opts };
                if (first.includes('=')) {
                    const [k = '', v = ''] = first.split('=');
                    all[k] = v;
                }
                nets.push({
                    key,
                    model: all.name ?? '',
                    mac: all.hwaddr ?? '',
                    bridge: all.bridge ?? '',
                    firewall: all.firewall === '1',
                    ip: [all.ip, all.ip6].filter((x) => x).join(', '),
                });
            }
        }
    }
    return {
        cores: n('cores') ?? 1,
        sockets: type === 'qemu' ? (n('sockets') ?? 1) : 1,
        cpu: type === 'qemu' ? s('cpu') || 'kvm64' : '',
        memory: n('memory') ?? 512,
        balloon: type === 'qemu' ? n('balloon') : null,
        swap: type === 'lxc' ? n('swap') : null,
        ostype: s('ostype'),
        bios: type === 'qemu' ? s('bios') || 'seabios' : '',
        machine: type === 'qemu' ? s('machine') : '',
        disks,
        nets,
    };
}

/** The CD drives of a VM config (drives with media=cdrom) and what is in them. */
export function cdromDrives(config: unknown): { key: string; volid: string }[] {
    if (!isObject(config)) return [];
    const out: { key: string; volid: string }[] = [];
    for (const key of Object.keys(config).sort()) {
        if (!PATTERNS.cdromKey.test(key) || typeof config[key] !== 'string') continue;
        const { first, opts } = propertyString(config[key] as string);
        if (opts.media !== 'cdrom') continue;
        out.push({ key, volid: first === 'none' || first === 'cdrom' ? '' : first });
    }
    return out;
}

// --------------------------------------------------------------------------------------------
// Tasks
// --------------------------------------------------------------------------------------------

export function toTask(entry: unknown): Task | null {
    if (!isObject(entry)) return null;
    const upid = str(entry.upid);
    if (!PATTERNS.upid.test(upid)) return null;
    const status = str(entry.status);
    const endtime = num(entry.endtime);
    const running = endtime === 0 && (status === '' || status === 'running');
    return {
        upid,
        node: str(entry.node),
        type: str(entry.type),
        id: str(entry.id),
        user: str(entry.user),
        status: running ? 'running' : status,
        starttime: num(entry.starttime),
        endtime,
        running,
        ok: !running && status === 'OK',
    };
}

/** Parses the fields of a UPID: UPID:node:pid:pstart:starttime:type:id:user: */
export function parseUpid(upid: string): { node: string; type: string; id: string; user: string } | null {
    if (!PATTERNS.upid.test(upid)) return null;
    const parts = upid.split(':');
    return { node: parts[1] ?? '', type: parts[5] ?? '', id: parts[6] ?? '', user: parts[7] ?? '' };
}

/** Keeps the tasks that belong to one of the user's visible guests. */
export function tasksForGuests(entries: unknown, vmids: Set<number>): Task[] {
    if (!Array.isArray(entries)) return [];
    const out: Task[] = [];
    for (const e of entries) {
        const t = toTask(e);
        if (!t) continue;
        if (!/^[0-9]+$/.test(t.id) || !vmids.has(Number(t.id))) continue;
        out.push(t);
    }
    return out.sort((a, b) => b.starttime - a.starttime);
}
