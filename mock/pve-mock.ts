// A mock of the parts of the Proxmox VE API the console uses: ticket login with TOTP second
// factor and ticket renewal, CSRF tokens, ACLs with roles and pool propagation, /cluster/resources
// filtered by VM.Audit, guest status and power actions as tasks, snapshots, vzdump backups and
// restores, ISO media, rrddata, task logs, and vncproxy/termproxy + vncwebsocket with a tiny RFB
// server and a termproxy shell. Error answers mimic PVE: the reason is in the HTTP status line.
//
// Run: node mock/pve-mock.ts [--port 8006] [--host 127.0.0.1] [--tls-cert file --tls-key file]
// Demo accounts are listed in docs/development.md.

import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { verifyTotp } from './totp.ts';
import { acceptWebSocket } from './ws.ts';
import type { WsConnection } from './ws.ts';

// --------------------------------------------------------------------------------------------
// Data model
// --------------------------------------------------------------------------------------------

export const ROLES: Record<string, string[]> = {
    PVEAuditor: ['VM.Audit', 'Datastore.Audit', 'Sys.Audit'],
    PVEVMUser: ['VM.Audit', 'VM.Console', 'VM.PowerMgmt', 'VM.Backup', 'VM.Config.CDROM', 'VM.Config.Cloudinit'],
    LumenCustomer: [
        'VM.Audit',
        'VM.Console',
        'VM.PowerMgmt',
        'VM.Backup',
        'VM.Config.CDROM',
        'VM.Snapshot',
        'VM.Snapshot.Rollback',
    ],
    PVEDatastoreUser: ['Datastore.Audit', 'Datastore.AllocateSpace'],
    PVEDatastoreAuditor: ['Datastore.Audit'],
    Administrator: [
        'VM.Audit', 'VM.Console', 'VM.PowerMgmt', 'VM.Backup', 'VM.Config.CDROM', 'VM.Snapshot',
        'VM.Snapshot.Rollback', 'VM.Allocate', 'Datastore.Audit', 'Datastore.AllocateSpace', 'Sys.Audit',
    ],
};

export interface MockUser {
    userid: string;
    password: string;
    totpSecret?: string;
    recovery?: string[];
    webauthnOnly?: boolean;
    acl: { path: string; role: string }[];
}

export interface MockGuest {
    vmid: number;
    type: 'qemu' | 'lxc';
    node: string;
    name: string;
    status: 'running' | 'stopped';
    pool: string;
    maxcpu: number;
    maxmem: number;
    maxdisk: number;
    startedAt: number;
    config: Record<string, string | number>;
    snapshots: { name: string; description: string; snaptime: number; vmstate: number; parent: string }[];
    lock: string;
    template?: boolean;
}

export interface MockTask {
    upid: string;
    node: string;
    type: string;
    id: string;
    user: string;
    starttime: number;
    durationMs: number;
    exitstatus: string;
    log: string[];
    done: boolean;
    effect?: () => void;
}

export interface Storage {
    storage: string;
    type: string;
    content: string[];
    total: number;
    used: number;
}

export interface Volume {
    volid: string;
    content: 'iso' | 'backup';
    size: number;
    ctime: number;
    vmid?: number;
    format: string;
    notes?: string;
}

const T0 = Math.floor(Date.parse('2026-11-28T02:00:00Z') / 1000);

function qemuConfig(vmid: number, name: string, cores: number, memory: number, disk: string, iso: string): Record<string, string | number> {
    const mac = `BC:24:11:${(vmid >> 8).toString(16).padStart(2, '0').toUpperCase()}:${(vmid & 255).toString(16).padStart(2, '0').toUpperCase()}:01`;
    return {
        name,
        cores,
        sockets: 1,
        cpu: 'x86-64-v2-AES',
        memory: String(memory),
        balloon: memory / 2,
        ostype: 'l26',
        bios: 'ovmf',
        machine: 'q35',
        scsihw: 'virtio-scsi-single',
        scsi0: `local-lvm:vm-${vmid}-disk-0,iothread=1,size=${disk}`,
        efidisk0: `local-lvm:vm-${vmid}-disk-1,efitype=4m,size=4M`,
        ide2: iso ? `local:iso/${iso},media=cdrom` : 'none,media=cdrom',
        net0: `virtio=${mac},bridge=vmbr0,firewall=1`,
        boot: 'order=scsi0;ide2;net0',
        onboot: 1,
        digest: randomBytes(20).toString('hex'),
    };
}

function lxcConfig(vmid: number, hostname: string, cores: number, memory: number, disk: string): Record<string, string | number> {
    return {
        hostname,
        cores,
        memory,
        swap: 512,
        ostype: 'debian',
        arch: 'amd64',
        rootfs: `local-lvm:subvol-${vmid}-disk-0,size=${disk}`,
        net0: `name=eth0,bridge=vmbr0,firewall=1,hwaddr=BC:24:11:00:${(vmid & 255).toString(16).padStart(2, '0').toUpperCase()}:02,ip=dhcp,type=veth`,
        unprivileged: 1,
        features: 'nesting=1',
        digest: randomBytes(20).toString('hex'),
    };
}

export function demoData() {
    const now = Date.now();
    const users: MockUser[] = [
        {
            userid: 'alice@pve',
            password: 'alice-demo-pass',
            acl: [
                { path: '/pool/customer-a', role: 'LumenCustomer' },
                { path: '/storage/backup', role: 'PVEDatastoreUser' },
                { path: '/storage/local', role: 'PVEDatastoreAuditor' },
                // A direct ACL on a guest outside any pool: hidden when the console shows pools only.
                { path: '/vms/105', role: 'PVEAuditor' },
            ],
        },
        {
            userid: 'bob@pam',
            password: 'bob-demo-pass',
            totpSecret: 'JBSWY3DPEHPK3PXP',
            recovery: ['a1b2-c3d4-e5f6', 'f6e5-d4c3-b2a1'],
            acl: [
                { path: '/pool/customer-b', role: 'PVEVMUser' },
                { path: '/storage/local', role: 'PVEDatastoreAuditor' },
            ],
        },
        { userid: 'carol@pve', password: 'carol-demo-pass', acl: [{ path: '/pool/customer-a', role: 'PVEAuditor' }] },
        { userid: 'dave@pve', password: 'dave-demo-pass', webauthnOnly: true, acl: [] },
        { userid: 'root@pam', password: 'root-demo-pass', acl: [{ path: '/', role: 'Administrator' }] },
    ];
    const g = (
        vmid: number,
        type: 'qemu' | 'lxc',
        node: string,
        name: string,
        status: 'running' | 'stopped',
        pool: string,
        cores: number,
        memMiB: number,
        disk: string,
        iso = '',
    ): MockGuest => ({
        vmid,
        type,
        node,
        name,
        status,
        pool,
        maxcpu: cores,
        maxmem: memMiB * 1024 * 1024,
        maxdisk: Number.parseInt(disk, 10) * 1024 ** 3,
        startedAt: now - (vmid * 3_637_000) % 900_000_000,
        config: type === 'qemu' ? qemuConfig(vmid, name, cores, memMiB, disk, iso) : lxcConfig(vmid, name, cores, memMiB, disk),
        snapshots: [],
        lock: '',
    });
    const guests: MockGuest[] = [
        g(100, 'qemu', 'pve1', 'web-a', 'running', 'customer-a', 2, 4096, '32G', 'debian-13.2.0-amd64-netinst.iso'),
        g(101, 'qemu', 'pve2', 'db-a', 'stopped', 'customer-a', 4, 8192, '64G'),
        g(102, 'lxc', 'pve1', 'cache-a', 'running', 'customer-a', 1, 1024, '8G'),
        g(105, 'qemu', 'pve1', 'legacy-direct', 'running', '', 1, 2048, '20G'),
        g(200, 'qemu', 'pve1', 'web-b', 'running', 'customer-b', 2, 2048, '32G'),
        g(201, 'lxc', 'pve2', 'worker-b', 'stopped', 'customer-b', 2, 2048, '16G'),
        g(900, 'qemu', 'pve1', 'infra-dns', 'running', '', 1, 1024, '10G'),
        { ...g(9000, 'qemu', 'pve1', 'debian-template', 'stopped', 'customer-a', 1, 1024, '10G'), template: true },
    ];
    const web = guests[0] as MockGuest;
    web.snapshots.push(
        { name: 'before-upgrade', description: 'Before the Debian 13 upgrade', snaptime: T0 - 86_400 * 3, vmstate: 0, parent: '' },
        { name: 'nightly', description: '', snaptime: T0 - 3600, vmstate: 0, parent: 'before-upgrade' },
    );
    const storages: Storage[] = [
        { storage: 'local', type: 'dir', content: ['iso', 'vztmpl'], total: 100 * 1024 ** 3, used: 22 * 1024 ** 3 },
        { storage: 'local-lvm', type: 'lvmthin', content: ['images', 'rootdir'], total: 800 * 1024 ** 3, used: 312 * 1024 ** 3 },
        { storage: 'backup', type: 'nfs', content: ['backup'], total: 2048 * 1024 ** 3, used: 640 * 1024 ** 3 },
    ];
    const volumes: Volume[] = [
        { volid: 'local:iso/debian-13.2.0-amd64-netinst.iso', content: 'iso', size: 754_974_720, ctime: T0 - 900_000, format: 'iso' },
        { volid: 'local:iso/ubuntu-24.04.3-live-server-amd64.iso', content: 'iso', size: 3_213_064_192, ctime: T0 - 800_000, format: 'iso' },
        { volid: 'local:iso/virtio-win-0.1.285.iso', content: 'iso', size: 771_276_800, ctime: T0 - 500_000, format: 'iso' },
    ];
    for (const guest of guests) {
        if (guest.template || guest.vmid === 900) continue;
        for (const days of [1, 2]) {
            const t = new Date((T0 - days * 86_400) * 1000);
            const stamp = t.toISOString().replace(/[-:]/g, '_').replace('T', '-').slice(0, 19);
            const kind = guest.type === 'qemu' ? 'qemu' : 'lxc';
            const ext = guest.type === 'qemu' ? 'vma.zst' : 'tar.zst';
            volumes.push({
                volid: `backup:backup/vzdump-${kind}-${guest.vmid}-${stamp}.${ext}`,
                content: 'backup',
                size: Math.round(guest.maxdisk * 0.18),
                ctime: T0 - days * 86_400,
                vmid: guest.vmid,
                format: ext,
                notes: `${guest.name} nightly`,
            });
        }
    }
    return { users, guests, storages, volumes, nodes: ['pve1', 'pve2'] };
}

// --------------------------------------------------------------------------------------------
// Mock server
// --------------------------------------------------------------------------------------------

export interface MockOptions {
    ticketTtlSeconds?: number;
    taskMs?: number;
}

class Reply extends Error {
    readonly status: number;
    readonly errors?: Record<string, string>;
    constructor(status: number, message: string, errors?: Record<string, string>) {
        super(message);
        this.status = status;
        this.errors = errors;
    }
}

interface ConsoleTicketRec {
    vmid: number;
    port: number;
    user: string;
    kind: 'vnc' | 'term';
    expires: number;
}

export class MockPve {
    readonly data = demoData();
    readonly tasks: MockTask[] = [];
    readonly events: string[] = [];
    renewals = 0;
    logins = 0;
    private readonly secret = randomBytes(32);
    private readonly ttl: number;
    private readonly taskMs: number;
    private readonly consoleTickets = new Map<string, ConsoleTicketRec>();
    private pid = 0x1000;
    private portSeq = 0;

    constructor(opts: MockOptions = {}) {
        this.ttl = opts.ticketTtlSeconds ?? 7200;
        this.taskMs = opts.taskMs ?? 600;
        this.seedTasks();
    }

    // --- tickets ------------------------------------------------------------------------

    private sign(data: string): string {
        return createHmac('sha256', this.secret).update(data).digest('base64url');
    }

    makeTicket(data: string, aad = ''): string {
        const time = Math.floor(Date.now() / 1000).toString(16).toUpperCase();
        return `PVE:${data}:${time}::${this.sign(`${data}:${time}:${aad}`)}`;
    }

    /** Returns the ticket's data (the user id or the TFA marker) if the signature and age are OK. */
    checkTicket(ticket: string, aad = ''): string | null {
        const m = /^PVE:([^:]+):([0-9A-F]{8})::([A-Za-z0-9_-]+)$/.exec(ticket);
        if (!m) return null;
        const [, data = '', time = '', sig = ''] = m;
        if (this.sign(`${data}:${time}:${aad}`) !== sig) return null;
        const age = Date.now() / 1000 - Number.parseInt(time, 16);
        if (age < -300 || age > this.ttl) return null;
        return data;
    }

    csrfFor(userid: string): string {
        const time = Math.floor(Date.now() / 1000).toString(16).toUpperCase();
        return `${time}:${this.sign(`csrf:${userid}:${time}`)}`;
    }

    checkCsrf(userid: string, token: string): boolean {
        const [time = '', sig = ''] = token.split(':');
        return /^[0-9A-F]{8}$/.test(time) && this.sign(`csrf:${userid}:${time}`) === sig;
    }

    user(userid: string): MockUser | undefined {
        return this.data.users.find((u) => u.userid === userid);
    }

    // --- permissions --------------------------------------------------------------------

    privs(userid: string, path: string): Set<string> {
        const user = this.user(userid);
        const out = new Set<string>();
        if (!user) return out;
        const paths = new Set<string>(['/']);
        const parts = path.split('/').filter((p) => p !== '');
        for (let i = 1; i <= parts.length; i++) paths.add(`/${parts.slice(0, i).join('/')}`);
        const vm = /^\/vms\/(\d+)$/.exec(path);
        if (vm) {
            const guest = this.data.guests.find((g) => g.vmid === Number(vm[1]));
            if (guest?.pool) paths.add(`/pool/${guest.pool}`);
        }
        for (const acl of user.acl) {
            if (paths.has(acl.path)) for (const p of ROLES[acl.role] ?? []) out.add(p);
        }
        return out;
    }

    need(userid: string, path: string, ...anyOf: string[]): void {
        const have = this.privs(userid, path);
        if (!anyOf.some((p) => have.has(p))) throw new Reply(403, `Permission check failed (${path}, ${anyOf.join(' | ')})`);
    }

    // --- tasks --------------------------------------------------------------------------

    private seedTasks(): void {
        for (const g of this.data.guests) {
            if (g.template) continue;
            for (const days of [1, 2]) {
                const task = this.newTask(g.node, 'vzdump', String(g.vmid), 'root@pam', 0, ['INFO: starting new backup job', `INFO: Finished Backup of VM ${g.vmid}`]);
                task.starttime = T0 - days * 86_400;
                task.upid = this.upid(g.node, task.starttime, 'vzdump', String(g.vmid), 'root@pam');
                task.done = true;
            }
        }
    }

    private upid(node: string, start: number, type: string, id: string, user: string): string {
        this.pid += 1;
        const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, '0');
        return `UPID:${node}:${hex(this.pid)}:${hex(this.pid * 17)}:${hex(start)}:${type}:${id}:${user}:`;
    }

    newTask(node: string, type: string, id: string, user: string, durationMs: number, log: string[], effect?: () => void): MockTask {
        const starttime = Math.floor(Date.now() / 1000);
        const task: MockTask = {
            upid: this.upid(node, starttime, type, id, user),
            node,
            type,
            id,
            user,
            starttime,
            durationMs,
            exitstatus: 'OK',
            log: [...log, 'TASK OK'],
            done: false,
            effect,
        };
        this.tasks.unshift(task);
        const finish = () => this.finish(task);
        if (durationMs <= 0) finish();
        else setTimeout(finish, durationMs).unref();
        return task;
    }

    private finish(task: MockTask): void {
        if (task.done) return;
        task.done = true;
        try {
            task.effect?.();
        } catch (err) {
            task.exitstatus = (err as Error).message;
            task.log[task.log.length - 1] = `TASK ERROR: ${task.exitstatus}`;
        }
    }

    private taskEntry(t: MockTask): Record<string, unknown> {
        const base: Record<string, unknown> = {
            upid: t.upid,
            node: t.node,
            pid: 0,
            pstart: 0,
            starttime: t.starttime,
            type: t.type,
            id: t.id,
            user: t.user,
        };
        if (t.done) {
            base.endtime = t.starttime + Math.max(1, Math.round(t.durationMs / 1000));
            base.status = t.exitstatus;
        }
        return base;
    }

    // --- request handling ---------------------------------------------------------------

    async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? '/', 'http://mock');
        const method = req.method ?? 'GET';
        try {
            if (!url.pathname.startsWith('/api2/json/')) throw new Reply(501, 'Method not implemented');
            const path = url.pathname.slice('/api2/json'.length).split('/').map(decodeURIComponent).join('/');
            let params: Record<string, string> = Object.fromEntries(url.searchParams);
            if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
                const chunks: Buffer[] = [];
                for await (const c of req) chunks.push(c as Buffer);
                const body = Buffer.concat(chunks).toString('utf8');
                if (body) params = { ...params, ...Object.fromEntries(new URLSearchParams(body)) };
            }
            const data = this.route(method, path, params, req);
            const text = JSON.stringify({ data });
            res.writeHead(200, { 'Content-Type': 'application/json;charset=UTF-8', 'Content-Length': Buffer.byteLength(text) });
            res.end(text);
        } catch (err) {
            const r = err instanceof Reply ? err : new Reply(500, (err as Error).message);
            const text = JSON.stringify({ data: null, ...(r.errors ? { errors: r.errors } : {}) });
            res.statusMessage = r.message.replace(/[\r\n]/g, ' ');
            res.writeHead(r.status, { 'Content-Type': 'application/json;charset=UTF-8' });
            res.end(text);
        }
    }

    private auth(req: IncomingMessage, method: string): string {
        const cookie = /(?:^|;\s*)PVEAuthCookie=([^;]+)/.exec(req.headers.cookie ?? '');
        const ticket = cookie ? decodeURIComponent(cookie[1] ?? '') : '';
        const userid = ticket ? this.checkTicket(ticket) : null;
        if (!userid || userid.startsWith('!tfa!') || !this.user(userid)) throw new Reply(401, 'No ticket');
        if (method !== 'GET') {
            const token = String(req.headers.csrfpreventiontoken ?? '');
            if (!this.checkCsrf(userid, token)) throw new Reply(401, 'Permission denied - invalid csrf token');
        }
        return userid;
    }

    private guestAt(node: string, type: string, vmid: string): MockGuest {
        const g = this.data.guests.find((x) => x.vmid === Number(vmid));
        if (!g) throw new Reply(500, `Configuration file 'nodes/${node}/qemu-server/${vmid}.conf' does not exist`);
        if (g.node !== node) throw new Reply(500, `Configuration file 'nodes/${node}/${type === 'qemu' ? 'qemu-server' : 'lxc'}/${vmid}.conf' does not exist`);
        if (g.type !== type) throw new Reply(500, `unable to find configuration file for ${type === 'qemu' ? 'VM' : 'CT'} ${vmid}`);
        return g;
    }

    private login(params: Record<string, string>): Record<string, unknown> {
        const username = params.username ?? '';
        const realm = params.realm;
        const userid = realm && !username.includes('@') ? `${username}@${realm}` : username;
        const password = params.password ?? '';
        const user = this.user(userid);
        this.logins += 1;
        if (params['tfa-challenge']) {
            const data = this.checkTicket(params['tfa-challenge'], userid);
            if (!user || !data?.startsWith('!tfa!')) throw new Reply(401, 'authentication failure');
            const [type, code = ''] = [password.slice(0, password.indexOf(':')), password.slice(password.indexOf(':') + 1)];
            let ok = false;
            if (type === 'totp' && user.totpSecret) ok = verifyTotp(user.totpSecret, code);
            if (type === 'recovery' && user.recovery) {
                const i = user.recovery.indexOf(code);
                if (i >= 0) {
                    user.recovery.splice(i, 1);
                    ok = true;
                }
            }
            if (!ok) throw new Reply(401, 'authentication failure');
            this.events.push(`tfa-ok:${userid}:${type}`);
            return { username: userid, ticket: this.makeTicket(userid), CSRFPreventionToken: this.csrfFor(userid), cap: {} };
        }
        if (!user) throw new Reply(401, 'authentication failure');
        // Renewal: the old ticket is sent as the password.
        if (password.startsWith('PVE:')) {
            if (this.checkTicket(password) !== userid) throw new Reply(401, 'authentication failure');
            this.renewals += 1;
            return { username: userid, ticket: this.makeTicket(userid), CSRFPreventionToken: this.csrfFor(userid), cap: {} };
        }
        if (password !== user.password) throw new Reply(401, 'authentication failure');
        if (user.totpSecret || user.webauthnOnly) {
            const challenge = user.webauthnOnly
                ? { webauthn: { challenge: 'x', allowCredentials: [] } }
                : { totp: true, recovery: (user.recovery ?? []).map(() => 1) };
            const marker = `!tfa!${encodeURIComponent(JSON.stringify(challenge))}`;
            return { username: userid, ticket: this.makeTicket(marker, userid), CSRFPreventionToken: '', NeedTFA: 1 };
        }
        return { username: userid, ticket: this.makeTicket(userid), CSRFPreventionToken: this.csrfFor(userid), cap: {} };
    }

    private resource(g: MockGuest): Record<string, unknown> {
        const running = g.status === 'running';
        const t = Date.now() / 1000;
        return {
            id: `${g.type}/${g.vmid}`,
            type: g.type,
            vmid: g.vmid,
            name: g.name,
            node: g.node,
            status: g.status,
            pool: g.pool || undefined,
            maxcpu: g.maxcpu,
            cpu: running ? 0.05 + 0.2 * Math.abs(Math.sin(t / 60 + g.vmid)) : 0,
            maxmem: g.maxmem,
            mem: running ? Math.round(g.maxmem * (0.35 + 0.2 * Math.abs(Math.sin(g.vmid)))) : 0,
            maxdisk: g.maxdisk,
            disk: g.type === 'lxc' ? Math.round(g.maxdisk * 0.4) : 0,
            uptime: running ? Math.round((Date.now() - g.startedAt) / 1000) : 0,
            template: g.template ? 1 : 0,
            tags: g.pool === 'customer-a' ? 'customer-a;prod' : '',
            lock: g.lock || undefined,
            netin: 0,
            netout: 0,
        };
    }

    private power(user: string, g: MockGuest, action: string): string {
        this.need(user, `/vms/${g.vmid}`, 'VM.PowerMgmt');
        const label = g.type === 'qemu' ? 'VM' : 'CT';
        if (action === 'start' && g.status === 'running') throw new Reply(500, `${label} ${g.vmid} already running`);
        if (['stop', 'shutdown', 'reboot', 'reset'].includes(action) && g.status !== 'running') {
            throw new Reply(500, `${label} ${g.vmid} not running`);
        }
        if (g.lock) throw new Reply(500, `${label} is locked (${g.lock})`);
        const type = { start: 'qmstart', stop: 'qmstop', shutdown: 'qmshutdown', reboot: 'qmreboot', reset: 'qmreset' }[action] ?? action;
        const taskType = g.type === 'qemu' ? type : type.replace('qm', 'vz');
        return this.newTask(g.node, taskType, String(g.vmid), user, this.taskMs, [`${action} ${label} ${g.vmid}`], () => {
            g.status = action === 'stop' || action === 'shutdown' ? 'stopped' : 'running';
            if (g.status === 'running') g.startedAt = Date.now();
        }).upid;
    }

    private rrd(g: MockGuest, timeframe: string): Record<string, number>[] {
        const step = { hour: 60, day: 1800, week: 10800, month: 43200, year: 604800 }[timeframe] ?? 60;
        const end = Math.floor(Date.now() / 1000 / step) * step;
        const out: Record<string, number>[] = [];
        for (let i = 69; i >= 0; i--) {
            const time = end - i * step;
            const w = time / step + g.vmid;
            const running = g.status === 'running' || i > 10;
            out.push({
                time,
                cpu: running ? 0.08 + 0.12 * (1 + Math.sin(w / 5)) / 2 + 0.05 * Math.abs(Math.sin(w * 1.7)) : 0,
                maxcpu: g.maxcpu,
                mem: running ? g.maxmem * (0.38 + 0.12 * (1 + Math.sin(w / 9)) / 2) : 0,
                maxmem: g.maxmem,
                netin: running ? 20_000 + 60_000 * Math.abs(Math.sin(w / 3)) : 0,
                netout: running ? 9_000 + 30_000 * Math.abs(Math.cos(w / 4)) : 0,
                diskread: running ? 4_000 + 50_000 * Math.abs(Math.sin(w / 7)) : 0,
                diskwrite: running ? 12_000 + 40_000 * Math.abs(Math.sin(w / 6)) : 0,
            });
        }
        return out;
    }

    private storagesFor(user: string, content?: string): Storage[] {
        return this.data.storages.filter(
            (s) =>
                (!content || s.content.includes(content)) &&
                ['Datastore.Audit', 'Datastore.AllocateSpace'].some((p) => this.privs(user, `/storage/${s.storage}`).has(p)),
        );
    }

    private route(method: string, path: string, p: Record<string, string>, req: IncomingMessage): unknown {
        if (method === 'GET' && path === '/version') return { version: '9.1.2', release: '9.1', repoid: 'mock' };
        if (method === 'GET' && path === '/access/domains') {
            return [
                { realm: 'pam', type: 'pam', comment: 'Linux PAM standard authentication' },
                { realm: 'pve', type: 'pve', comment: 'Proxmox VE authentication server', default: 1 },
                { realm: 'sso', type: 'openid', comment: 'Company sign-in' },
            ];
        }
        if (method === 'POST' && path === '/access/ticket') return this.login(p);

        const user = this.auth(req, method);

        if (method === 'GET' && path === '/access/permissions') {
            if (p.path) return { [p.path]: Object.fromEntries([...this.privs(user, p.path)].map((x) => [x, 1])) };
            const u = this.user(user);
            return Object.fromEntries((u?.acl ?? []).map((a) => [a.path, Object.fromEntries([...this.privs(user, a.path)].map((x) => [x, 1]))]));
        }
        if (method === 'GET' && path === '/cluster/resources') {
            return this.data.guests
                .filter((g) => this.privs(user, `/vms/${g.vmid}`).has('VM.Audit'))
                .map((g) => this.resource(g))
                .filter((r) => !p.type || p.type === 'vm');
        }
        if (method === 'GET' && path === '/cluster/tasks') {
            const sysAudit = this.privs(user, '/').has('Sys.Audit');
            return this.tasks.filter((t) => sysAudit || t.user === user).slice(0, 200).map((t) => this.taskEntry(t));
        }

        let m = /^\/nodes\/([^/]+)\/tasks$/.exec(path);
        if (m && method === 'GET') {
            const node = m[1];
            return this.tasks
                .filter((t) => t.node === node && (!p.vmid || t.id === p.vmid))
                .filter((t) => t.user === user || this.privs(user, `/vms/${t.id}`).has('VM.Audit'))
                .slice(0, Number(p.limit ?? 50))
                .map((t) => this.taskEntry(t));
        }
        m = /^\/nodes\/([^/]+)\/tasks\/(UPID:[^/]+)\/(status|log)$/.exec(path);
        if (m && method === 'GET') {
            const t = this.tasks.find((x) => x.upid === m?.[2]);
            if (!t) throw new Reply(500, 'no such task');
            if (t.user !== user && !this.privs(user, `/vms/${t.id}`).has('VM.Audit')) throw new Reply(403, 'Permission check failed');
            if (m[3] === 'log') return t.log.map((line, i) => ({ n: i + 1, t: line }));
            const e = this.taskEntry(t);
            return { ...e, status: t.done ? 'stopped' : 'running', exitstatus: t.done ? t.exitstatus : undefined };
        }
        m = /^\/nodes\/([^/]+)\/storage$/.exec(path);
        if (m && method === 'GET') {
            return this.storagesFor(user, p.content).map((s) => ({
                storage: s.storage,
                type: s.type,
                content: s.content.join(','),
                total: s.total,
                used: s.used,
                avail: s.total - s.used,
                active: 1,
                enabled: 1,
                shared: s.storage === 'backup' ? 1 : 0,
            }));
        }
        m = /^\/nodes\/([^/]+)\/storage\/([^/]+)\/content$/.exec(path);
        if (m && method === 'GET') {
            const storage = m[2] ?? '';
            if (!this.data.storages.some((s) => s.storage === storage)) throw new Reply(500, `storage '${storage}' does not exist`);
            this.need(user, `/storage/${storage}`, 'Datastore.Audit', 'Datastore.AllocateSpace');
            return this.data.volumes
                .filter((v) => v.volid.startsWith(`${storage}:`) && (!p.content || v.content === p.content))
                .filter((v) => !p.vmid || v.vmid === Number(p.vmid))
                .map((v) => ({ ...v, vmid: v.vmid }));
        }
        m = /^\/nodes\/([^/]+)\/vzdump$/.exec(path);
        if (m && method === 'POST') {
            const g = this.data.guests.find((x) => x.vmid === Number(p.vmid));
            if (!g) throw new Reply(500, 'guest not found');
            this.need(user, `/vms/${g.vmid}`, 'VM.Backup');
            this.need(user, `/storage/${p.storage}`, 'Datastore.AllocateSpace');
            return this.newTask(m[1] ?? '', 'vzdump', String(g.vmid), user, this.taskMs * 2, ['INFO: starting new backup job', `INFO: Starting Backup of VM ${g.vmid} (${g.type})`, 'INFO: creating vzdump archive'], () => {
                const t = new Date();
                const stamp = t.toISOString().replace(/[-:]/g, '_').replace('T', '-').slice(0, 19);
                const ext = g.type === 'qemu' ? 'vma.zst' : 'tar.zst';
                this.data.volumes.push({
                    volid: `${p.storage}:backup/vzdump-${g.type}-${g.vmid}-${stamp}.${ext}`,
                    content: 'backup',
                    size: Math.round(g.maxdisk * 0.2),
                    ctime: Math.floor(t.getTime() / 1000),
                    vmid: g.vmid,
                    format: ext,
                    notes: (p['notes-template'] ?? '').replace('{{guestname}}', g.name),
                });
            }).upid;
        }
        m = /^\/nodes\/([^/]+)\/(qemu|lxc)$/.exec(path);
        if (m && method === 'POST') {
            const g = this.data.guests.find((x) => x.vmid === Number(p.vmid));
            const archive = m[2] === 'qemu' ? p.archive : p.ostemplate;
            if (!g || !archive) throw new Reply(403, 'Permission check failed (/vms/' + p.vmid + ', VM.Allocate)');
            if (p.force !== '1') throw new Reply(500, `unable to restore VM ${g.vmid} - VM ${g.vmid} already exists`);
            this.need(user, `/vms/${g.vmid}`, 'VM.Backup');
            if (g.status !== 'stopped') throw new Reply(500, `unable to restore ${g.vmid} - VM is running`);
            if (!this.data.volumes.some((v) => v.volid === archive)) throw new Reply(500, 'archive not found');
            g.lock = 'create';
            return this.newTask(m[1] ?? '', m[2] === 'qemu' ? 'qmrestore' : 'vzrestore', String(g.vmid), user, this.taskMs * 2, [`restore vma archive: ${archive}`], () => {
                g.lock = '';
                g.snapshots = [];
            }).upid;
        }

        m = /^\/nodes\/([^/]+)\/(qemu|lxc)\/(\d+)\/(.+)$/.exec(path);
        if (!m) throw new Reply(501, `Method '${method} ${path}' not implemented`);
        const [, node = '', type = '', vmid = '', rest = ''] = m;
        const g = this.guestAt(node, type, vmid);
        const vmPath = `/vms/${g.vmid}`;
        if (method === 'GET' && rest === 'status/current') {
            this.need(user, vmPath, 'VM.Audit');
            const r = this.resource(g);
            return { ...r, cpus: g.maxcpu, qmpstatus: g.status, ha: { managed: 0 }, lock: g.lock || undefined };
        }
        const power = /^status\/(start|stop|shutdown|reboot|reset)$/.exec(rest);
        if (method === 'POST' && power) {
            if (power[1] === 'reset' && g.type !== 'qemu') throw new Reply(501, 'not implemented');
            return this.power(user, g, power[1] ?? '');
        }
        if (method === 'GET' && rest === 'rrddata') {
            this.need(user, vmPath, 'VM.Audit');
            if (!p.timeframe) throw new Reply(400, 'Parameter verification failed.', { timeframe: 'property is missing and it is not optional' });
            return this.rrd(g, p.timeframe);
        }
        if (method === 'GET' && rest === 'config') {
            this.need(user, vmPath, 'VM.Audit');
            return g.config;
        }
        if (method === 'PUT' && rest === 'config') {
            for (const key of Object.keys(p)) {
                if (key === 'digest') continue;
                const current = String(g.config[key] ?? '');
                if (!current.includes('media=cdrom') || !(p[key] ?? '').endsWith('media=cdrom')) {
                    throw new Reply(403, `Permission check failed (${vmPath}, VM.Config.Disk)`);
                }
            }
            this.need(user, vmPath, 'VM.Config.CDROM');
            if (p.digest && p.digest !== g.config.digest) throw new Reply(500, 'detected modified configuration - file changed by other user? Try again.');
            for (const key of Object.keys(p)) if (key !== 'digest') g.config[key] = p[key] ?? '';
            g.config.digest = randomBytes(20).toString('hex');
            return null;
        }
        if (method === 'GET' && rest === 'snapshot') {
            this.need(user, vmPath, 'VM.Audit');
            return [...g.snapshots, { name: 'current', description: 'You are here!', parent: g.snapshots.at(-1)?.name ?? '', running: g.status === 'running' ? 1 : 0 }];
        }
        if (method === 'POST' && rest === 'snapshot') {
            this.need(user, vmPath, 'VM.Snapshot');
            const name = p.snapname ?? '';
            if (!/^[A-Za-z][A-Za-z0-9_-]+$/.test(name)) throw new Reply(400, 'Parameter verification failed.', { snapname: 'invalid format' });
            if (g.snapshots.some((s) => s.name === name)) throw new Reply(500, `snapshot name '${name}' already used`);
            return this.newTask(node, g.type === 'qemu' ? 'qmsnapshot' : 'vzsnapshot', vmid, user, this.taskMs, [`snapshot ${name}`], () => {
                g.snapshots.push({
                    name,
                    description: p.description ?? '',
                    snaptime: Math.floor(Date.now() / 1000),
                    vmstate: p.vmstate === '1' ? 1 : 0,
                    parent: g.snapshots.at(-1)?.name ?? '',
                });
            }).upid;
        }
        const snap = /^snapshot\/([^/]+)(\/rollback)?$/.exec(rest);
        if (snap) {
            const name = snap[1] ?? '';
            const s = g.snapshots.find((x) => x.name === name);
            if (method === 'POST' && snap[2]) {
                this.need(user, vmPath, 'VM.Snapshot.Rollback');
                if (!s) throw new Reply(500, `snapshot '${name}' does not exist`);
                return this.newTask(node, g.type === 'qemu' ? 'qmrollback' : 'vzrollback', vmid, user, this.taskMs, [`rollback to ${name}`], () => {
                    g.status = s.vmstate ? 'running' : 'stopped';
                    g.snapshots = g.snapshots.filter((x) => x.snaptime <= s.snaptime);
                }).upid;
            }
            if (method === 'DELETE' && !snap[2]) {
                this.need(user, vmPath, 'VM.Snapshot');
                if (!s) throw new Reply(500, `snapshot '${name}' does not exist`);
                return this.newTask(node, g.type === 'qemu' ? 'qmdelsnapshot' : 'vzdelsnapshot', vmid, user, this.taskMs, [`delete snapshot ${name}`], () => {
                    g.snapshots = g.snapshots.filter((x) => x.name !== name);
                }).upid;
            }
        }
        if (method === 'POST' && (rest === 'vncproxy' || rest === 'termproxy')) {
            this.need(user, vmPath, 'VM.Console');
            if (g.status !== 'running') throw new Reply(500, `${g.type === 'qemu' ? 'VM' : 'CT'} ${vmid} not running`);
            this.portSeq = (this.portSeq + 1) % 100;
            const port = 5900 + this.portSeq;
            const ticket = `PVEVNC:${Math.floor(Date.now() / 1000).toString(16).toUpperCase()}::${randomBytes(24).toString('base64url')}`;
            this.consoleTickets.set(ticket, { vmid: g.vmid, port, user, kind: rest === 'vncproxy' ? 'vnc' : 'term', expires: Date.now() + 40_000 });
            const upid = this.newTask(node, rest === 'vncproxy' ? 'vncproxy' : 'termproxy', vmid, user, 0, ['console started']).upid;
            return { port: String(port), ticket, user, upid, cert: '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n' };
        }
        throw new Reply(501, `Method '${method} ${path}' not implemented`);
    }

    // --- console sockets ----------------------------------------------------------------

    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
        const refuse = (status: number, msg: string) => {
            this.events.push(`ws-refused:${status}:${msg}`);
            socket.end(`HTTP/1.1 ${status} ${msg}\r\n\r\n`);
        };
        const url = new URL(req.url ?? '/', 'http://mock');
        const m = /^\/api2\/json\/nodes\/([^/]+)\/(qemu|lxc)\/(\d+)\/vncwebsocket$/.exec(url.pathname);
        if (!m) return refuse(404, 'Not Found');
        let user: string;
        try {
            user = this.auth(req, 'GET');
        } catch {
            return refuse(401, 'No ticket');
        }
        const g = this.data.guests.find((x) => x.vmid === Number(m[3]));
        if (!g || !this.privs(user, `/vms/${g.vmid}`).has('VM.Console')) return refuse(403, 'Permission check failed');
        const vncticket = url.searchParams.get('vncticket') ?? '';
        const rec = this.consoleTickets.get(vncticket);
        if (!rec || rec.vmid !== g.vmid || String(rec.port) !== url.searchParams.get('port') || rec.expires < Date.now()) {
            return refuse(401, 'invalid vnc ticket');
        }
        this.consoleTickets.delete(vncticket);
        const conn = acceptWebSocket(req, socket, head);
        this.events.push(`ws-open:${rec.kind}:${g.vmid}:${user}`);
        if (rec.kind === 'vnc') runRfb(conn, g, vncticket, (e) => this.events.push(e));
        else runTermproxy(conn, g, `${rec.user}:${vncticket}`, (e) => this.events.push(e));
    }
}

// --------------------------------------------------------------------------------------------
// RFB 3.8 server (VNC auth accepted with any response, raw encoding, one full frame)
// --------------------------------------------------------------------------------------------

const FB_W = 800;
const FB_H = 450;

function hexRgb(hex: string): [number, number, number] {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function drawScreen(name: string): Uint8Array {
    // RGB pixels of a fake boot screen: dark gradient, a panel and progress bars.
    const px = new Uint8Array(FB_W * FB_H * 3);
    const top = hexRgb('#0A1224');
    const bottom = hexRgb('#17243F');
    const accent = hexRgb('#5BDFFF');
    const royal = hexRgb('#2B8FF0');
    const panel = hexRgb('#0F1A30');
    let seed = 0;
    for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) & 0xffff;
    for (let y = 0; y < FB_H; y++) {
        for (let x = 0; x < FB_W; x++) {
            const t = y / FB_H;
            let c: [number, number, number] = [
                Math.round(top[0] + (bottom[0] - top[0]) * t),
                Math.round(top[1] + (bottom[1] - top[1]) * t),
                Math.round(top[2] + (bottom[2] - top[2]) * t),
            ];
            if (x > 80 && x < 720 && y > 90 && y < 360) c = panel;
            if (x > 80 && x < 720 && y > 90 && y < 96) c = accent;
            for (let i = 0; i < 6; i++) {
                const by = 130 + i * 34;
                const len = 140 + ((seed >> i) % 7) * 60;
                if (y > by && y < by + 12 && x > 120 && x < 120 + len) c = i % 2 === 0 ? royal : accent;
            }
            const o = (y * FB_W + x) * 3;
            px[o] = c[0];
            px[o + 1] = c[1];
            px[o + 2] = c[2];
        }
    }
    return px;
}

interface PixelFormat {
    bpp: number;
    bigEndian: boolean;
    rShift: number;
    gShift: number;
    bShift: number;
}

function encodeRaw(rgb: Uint8Array, f: PixelFormat): Buffer {
    const bytes = f.bpp / 8;
    const out = Buffer.alloc(FB_W * FB_H * bytes);
    for (let i = 0; i < FB_W * FB_H; i++) {
        const v = (((rgb[i * 3] ?? 0) << f.rShift) | ((rgb[i * 3 + 1] ?? 0) << f.gShift) | ((rgb[i * 3 + 2] ?? 0) << f.bShift)) >>> 0;
        if (bytes === 4) {
            if (f.bigEndian) out.writeUInt32BE(v, i * 4);
            else out.writeUInt32LE(v, i * 4);
        } else if (bytes === 2) {
            if (f.bigEndian) out.writeUInt16BE(v & 0xffff, i * 2);
            else out.writeUInt16LE(v & 0xffff, i * 2);
        } else out[i] = v & 0xff;
    }
    return out;
}

function runRfb(conn: WsConnection, g: MockGuest, _ticket: string, event: (e: string) => void): void {
    let buf = Buffer.alloc(0);
    let stage: 'version' | 'security' | 'auth' | 'init' | 'normal' = 'version';
    let format: PixelFormat = { bpp: 32, bigEndian: false, rShift: 16, gShift: 8, bShift: 0 };
    let sentFull = false;
    const screen = drawScreen(g.name);
    conn.send(Buffer.from('RFB 003.008\n'));
    const need = (n: number) => buf.length >= n;
    const take = (n: number) => {
        const out = buf.subarray(0, n);
        buf = buf.subarray(n);
        return out;
    };
    const sendFrame = () => {
        const header = Buffer.alloc(4 + 12);
        header[0] = 0;
        header.writeUInt16BE(1, 2);
        header.writeUInt16BE(0, 4);
        header.writeUInt16BE(0, 6);
        header.writeUInt16BE(FB_W, 8);
        header.writeUInt16BE(FB_H, 10);
        header.writeInt32BE(0, 12);
        conn.send(Buffer.concat([header, encodeRaw(screen, format)]));
        sentFull = true;
        event(`rfb-frame:${g.vmid}`);
    };
    conn.onMessage((data) => {
        buf = Buffer.concat([buf, data]);
        for (;;) {
            if (stage === 'version') {
                if (!need(12)) return;
                take(12);
                conn.send(Buffer.from([1, 2]));
                stage = 'security';
            } else if (stage === 'security') {
                if (!need(1)) return;
                take(1);
                conn.send(randomBytes(16));
                stage = 'auth';
            } else if (stage === 'auth') {
                if (!need(16)) return;
                take(16);
                conn.send(Buffer.from([0, 0, 0, 0]));
                event(`rfb-auth:${g.vmid}`);
                stage = 'init';
            } else if (stage === 'init') {
                if (!need(1)) return;
                take(1);
                const name = Buffer.from(`${g.name} (mock)`);
                const init = Buffer.alloc(24);
                init.writeUInt16BE(FB_W, 0);
                init.writeUInt16BE(FB_H, 2);
                Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]).copy(init, 4);
                init.writeUInt32BE(name.length, 20);
                conn.send(Buffer.concat([init, name]));
                stage = 'normal';
            } else {
                if (!need(1)) return;
                const type = buf[0];
                if (type === 0) {
                    if (!need(20)) return;
                    const m = take(20);
                    format = { bpp: m[4] ?? 32, bigEndian: m[6] === 1, rShift: m[14] ?? 16, gShift: m[15] ?? 8, bShift: m[16] ?? 0 };
                } else if (type === 2) {
                    if (!need(4)) return;
                    const n = buf.readUInt16BE(2);
                    if (!need(4 + n * 4)) return;
                    take(4 + n * 4);
                } else if (type === 3) {
                    if (!need(10)) return;
                    const m = take(10);
                    if (!sentFull || m[1] === 0) sendFrame();
                } else if (type === 4) {
                    if (!need(8)) return;
                    take(8);
                    event(`rfb-key:${g.vmid}`);
                } else if (type === 5) {
                    if (!need(6)) return;
                    take(6);
                } else if (type === 6) {
                    if (!need(8)) return;
                    const n = buf.readUInt32BE(4);
                    if (!need(8 + n)) return;
                    take(8 + n);
                } else if (type === 150) {
                    if (!need(10)) return;
                    take(10);
                } else {
                    conn.close();
                    return;
                }
            }
        }
    });
}

// --------------------------------------------------------------------------------------------
// termproxy: "user:ticket\n" first, then "0:<len>:<data>" input, "1:<cols>:<rows>:" resize, "2" ping
// --------------------------------------------------------------------------------------------

function runTermproxy(conn: WsConnection, g: MockGuest, expectedAuth: string, event: (e: string) => void): void {
    let authed = false;
    let line = '';
    const prompt = `\x1b[1;36mroot@${g.name}\x1b[0m:~# `;
    const out = (s: string) => conn.send(Buffer.from(s, 'utf8'));
    const run = (cmd: string) => {
        const c = cmd.trim();
        if (c === '') return '';
        if (c === 'hostname') return `${g.name}\r\n`;
        if (c === 'uptime') return ' 12:00:00 up 3 days,  2:14,  1 user,  load average: 0.08, 0.05, 0.01\r\n';
        if (c === 'whoami') return 'root\r\n';
        if (c === 'help') return 'mock shell: hostname, uptime, whoami, help\r\n';
        return `-bash: ${c.slice(0, 40)}: command not found\r\n`;
    };
    conn.onMessage((data) => {
        const text = data.toString('utf8');
        if (!authed) {
            if (text !== `${expectedAuth}\n`) {
                event(`term-auth-bad:${g.vmid}`);
                conn.close();
                return;
            }
            authed = true;
            event(`term-auth-ok:${g.vmid}`);
            out('OK');
            out(`\r\nDebian GNU/Linux 13 ${g.name} tty1 (mock container ${g.vmid})\r\n\r\n${prompt}`);
            return;
        }
        if (text === '2') return;
        if (text.startsWith('1:')) return;
        const m = /^0:(\d+):([\s\S]*)$/.exec(text);
        if (!m) return;
        for (const ch of m[2] ?? '') {
            if (ch === '\r') {
                out(`\r\n${run(line)}${prompt}`);
                event(`term-cmd:${line}`);
                line = '';
            } else if (ch === '\x7f') {
                if (line.length > 0) {
                    line = line.slice(0, -1);
                    out('\b \b');
                }
            } else if (ch >= ' ') {
                line += ch;
                out(ch);
            }
        }
    });
}

// --------------------------------------------------------------------------------------------

export function startMock(opts: MockOptions & { port?: number; host?: string; cert?: string; key?: string } = {}) {
    const mock = new MockPve(opts);
    const handler = (req: IncomingMessage, res: ServerResponse) => void mock.handle(req, res);
    const server = opts.cert && opts.key ? https.createServer({ cert: opts.cert, key: opts.key }, handler) : http.createServer(handler);
    server.on('upgrade', (req, socket, head) => mock.upgrade(req, socket, head));
    return new Promise<{ mock: MockPve; server: http.Server; url: string }>((resolve) => {
        server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({ mock, server, url: `${opts.cert ? 'https' : 'http'}://127.0.0.1:${port}` });
        });
    });
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const arg = (name: string) => {
        const i = process.argv.indexOf(name);
        return i > 0 ? process.argv[i + 1] : undefined;
    };
    const cert = arg('--tls-cert');
    const key = arg('--tls-key');
    void startMock({
        port: Number(arg('--port') ?? 8006),
        host: arg('--host') ?? '127.0.0.1',
        cert: cert ? readFileSync(cert, 'utf8') : undefined,
        key: key ? readFileSync(key, 'utf8') : undefined,
    }).then(({ url }) => process.stderr.write(`mock PVE API on ${url}\n`));
}
