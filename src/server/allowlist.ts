// The only Proxmox VE API calls this server can make. PveClient checks every request against this
// list before anything is sent, so a bug in a route handler cannot reach another endpoint, another
// method or a parameter that is not named here (for example a VM config key other than a CD drive).
//
// Paths are matched before URL encoding. Every placeholder pattern excludes '/', '?', '#', '%' and
// whitespace, so one segment can never turn into several.

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface Rule {
    name: string;
    method: Method;
    path: RegExp;
    /** Allowed parameter names (exact strings or patterns). No entry: no parameters. */
    params?: (string | RegExp)[];
    /** Parameters that must be present (for example `archive` on a restore). */
    required?: string[];
}

const NODE = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const VMID = '[1-9][0-9]{2,8}';
const TYPE = '(?:qemu|lxc)';
const SNAP = '[A-Za-z][A-Za-z0-9_-]{1,39}';
const STORAGE = '[A-Za-z][A-Za-z0-9._-]{0,63}';
const UPID = 'UPID:[A-Za-z0-9.!@_:-]{20,240}';
const GUEST = `/nodes/${NODE}/${TYPE}/${VMID}`;

const re = (path: string) => new RegExp(`^${path}$`);

export const RULES: readonly Rule[] = [
    { name: 'version', method: 'GET', path: re('/version') },
    { name: 'realms', method: 'GET', path: re('/access/domains') },
    {
        name: 'login',
        method: 'POST',
        path: re('/access/ticket'),
        params: ['username', 'password', 'realm', 'tfa-challenge'],
        required: ['username', 'password'],
    },
    { name: 'permissions', method: 'GET', path: re('/access/permissions'), params: ['path'] },
    { name: 'resources', method: 'GET', path: re('/cluster/resources'), params: ['type'] },
    { name: 'cluster-tasks', method: 'GET', path: re('/cluster/tasks') },
    { name: 'status', method: 'GET', path: re(`${GUEST}/status/current`) },
    { name: 'power', method: 'POST', path: re(`${GUEST}/status/(?:start|stop|shutdown|reboot)`) },
    { name: 'reset', method: 'POST', path: re(`/nodes/${NODE}/qemu/${VMID}/status/reset`) },
    { name: 'rrd', method: 'GET', path: re(`${GUEST}/rrddata`), params: ['timeframe', 'cf'], required: ['timeframe'] },
    { name: 'config', method: 'GET', path: re(`${GUEST}/config`) },
    {
        name: 'cdrom',
        method: 'PUT',
        path: re(`/nodes/${NODE}/qemu/${VMID}/config`),
        params: [/^(?:ide[0-3]|sata[0-5]|scsi(?:[0-9]|[1-2][0-9]|30))$/, 'digest'],
    },
    { name: 'snapshots', method: 'GET', path: re(`${GUEST}/snapshot`) },
    {
        name: 'snapshot-create',
        method: 'POST',
        path: re(`${GUEST}/snapshot`),
        params: ['snapname', 'description', 'vmstate'],
        required: ['snapname'],
    },
    { name: 'snapshot-rollback', method: 'POST', path: re(`${GUEST}/snapshot/${SNAP}/rollback`) },
    { name: 'snapshot-delete', method: 'DELETE', path: re(`${GUEST}/snapshot/${SNAP}`) },
    { name: 'storages', method: 'GET', path: re(`/nodes/${NODE}/storage`), params: ['content'] },
    {
        name: 'storage-content',
        method: 'GET',
        path: re(`/nodes/${NODE}/storage/${STORAGE}/content`),
        params: ['content', 'vmid'],
        required: ['content'],
    },
    {
        name: 'backup',
        method: 'POST',
        path: re(`/nodes/${NODE}/vzdump`),
        params: ['vmid', 'storage', 'mode', 'compress', 'notes-template'],
        required: ['vmid', 'storage'],
    },
    {
        name: 'restore-qemu',
        method: 'POST',
        path: re(`/nodes/${NODE}/qemu`),
        params: ['vmid', 'archive', 'force'],
        required: ['vmid', 'archive', 'force'],
    },
    {
        name: 'restore-lxc',
        method: 'POST',
        path: re(`/nodes/${NODE}/lxc`),
        params: ['vmid', 'ostemplate', 'restore', 'force'],
        required: ['vmid', 'ostemplate', 'restore', 'force'],
    },
    { name: 'vncproxy', method: 'POST', path: re(`${GUEST}/vncproxy`), params: ['websocket', 'generate-password'] },
    { name: 'termproxy', method: 'POST', path: re(`/nodes/${NODE}/lxc/${VMID}/termproxy`) },
    {
        name: 'vncwebsocket',
        method: 'GET',
        path: re(`${GUEST}/vncwebsocket`),
        params: ['port', 'vncticket'],
        required: ['port', 'vncticket'],
    },
    { name: 'node-tasks', method: 'GET', path: re(`/nodes/${NODE}/tasks`), params: ['vmid', 'limit', 'start'] },
    { name: 'task-status', method: 'GET', path: re(`/nodes/${NODE}/tasks/${UPID}/status`) },
    { name: 'task-log', method: 'GET', path: re(`/nodes/${NODE}/tasks/${UPID}/log`), params: ['start', 'limit'] },
];

export class NotAllowed extends Error {}

/** Returns the matching rule or throws NotAllowed. */
export function assertAllowed(method: string, path: string, params: Record<string, unknown> = {}): Rule {
    if (/[?#%\s\\]|\/\/|\/\.\.?(?:\/|$)/.test(path)) throw new NotAllowed(`unsafe path: ${method} ${path}`);
    const rule = RULES.find((r) => r.method === method && r.path.test(path));
    if (!rule) throw new NotAllowed(`not on the allow-list: ${method} ${path}`);
    const allowed = rule.params ?? [];
    for (const key of Object.keys(params)) {
        if (params[key] === undefined) continue;
        const ok = allowed.some((a) => (typeof a === 'string' ? a === key : a.test(key)));
        if (!ok) throw new NotAllowed(`parameter "${key}" not allowed for ${rule.name}`);
    }
    for (const key of rule.required ?? []) {
        if (params[key] === undefined || params[key] === '') {
            throw new NotAllowed(`parameter "${key}" required for ${rule.name}`);
        }
    }
    return rule;
}
