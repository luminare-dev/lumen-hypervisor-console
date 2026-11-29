// Types of the console's own HTTP API (backend <-> web app). The browser never talks to the
// Proxmox VE API directly and never sees a PVE ticket.

export type GuestType = 'qemu' | 'lxc';
export type PowerAction = 'start' | 'stop' | 'shutdown' | 'reboot' | 'reset';

export interface Realm {
    realm: string;
    type: string;
    comment: string;
    default: boolean;
}

export interface SessionInfo {
    user: string;
    csrf: string;
    expiresAt: number;
    idleSeconds: number;
}

export type LoginResponse =
    | { status: 'ok'; session: SessionInfo }
    | { status: 'tfa'; methods: TfaMethod[] };

export type TfaMethod = 'totp' | 'recovery' | 'yubico';

export interface Guest {
    vmid: number;
    type: GuestType;
    node: string;
    name: string;
    status: string;
    pool: string;
    cpu: number;
    maxcpu: number;
    mem: number;
    maxmem: number;
    disk: number;
    maxdisk: number;
    uptime: number;
    tags: string[];
    lock: string;
}

/** What the logged-in user may do with one guest, read from PVE's own permission answer. */
export interface Caps {
    audit: boolean;
    power: boolean;
    console: boolean;
    snapshot: boolean;
    rollback: boolean;
    backup: boolean;
    cdrom: boolean;
}

export interface GuestDetail extends Guest {
    caps: Caps;
    qmpstatus: string;
    ha: string;
}

export interface RrdPoint {
    time: number;
    cpu: number | null;
    mem: number | null;
    maxmem: number | null;
    netin: number | null;
    netout: number | null;
    diskread: number | null;
    diskwrite: number | null;
}

export interface Snapshot {
    name: string;
    description: string;
    snaptime: number;
    vmstate: boolean;
    parent: string;
}

export interface BackupStorage {
    storage: string;
    type: string;
    avail: number;
    total: number;
}

export interface Backup {
    volid: string;
    storage: string;
    size: number;
    ctime: number;
    format: string;
    notes: string;
    protected: boolean;
}

export interface CdromDrive {
    key: string;
    volid: string;
}

export interface Iso {
    volid: string;
    name: string;
    size: number;
}

export interface Hardware {
    cores: number;
    sockets: number;
    cpu: string;
    memory: number;
    balloon: number | null;
    swap: number | null;
    ostype: string;
    bios: string;
    machine: string;
    disks: { key: string; storage: string; size: string; media: string }[];
    nets: { key: string; model: string; bridge: string; mac: string; firewall: boolean; ip: string }[];
}

export interface Task {
    upid: string;
    node: string;
    type: string;
    id: string;
    user: string;
    status: string;
    starttime: number;
    endtime: number;
    running: boolean;
    ok: boolean;
}

export interface TaskStarted {
    upid: string;
    node: string;
}

export interface ConsoleTicket {
    id: string;
    kind: 'vnc' | 'term';
    /** Only for VNC: noVNC answers the VNC password challenge with the short-lived PVE ticket. */
    password: string;
}

export interface ApiError {
    error: 'bad_request' | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'upstream' | 'conflict';
    message: string;
}
