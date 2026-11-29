import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotAllowed, RULES, assertAllowed } from '../../src/server/allowlist.ts';

const ok = (m: string, p: string, params: Record<string, unknown> = {}) => assert.ok(assertAllowed(m, p, params));
const no = (m: string, p: string, params: Record<string, unknown> = {}) => assert.throws(() => assertAllowed(m, p, params), NotAllowed);

test('guest power actions and reads are allowed', () => {
    ok('GET', '/cluster/resources', { type: 'vm' });
    ok('POST', '/nodes/pve1/qemu/100/status/start');
    ok('POST', '/nodes/pve-2/lxc/201/status/shutdown');
    ok('POST', '/nodes/pve1/qemu/100/status/reset');
    ok('GET', '/nodes/pve1/qemu/100/rrddata', { timeframe: 'hour', cf: 'AVERAGE' });
});

test('containers have no reset, and unknown actions are refused', () => {
    no('POST', '/nodes/pve1/lxc/201/status/reset');
    no('POST', '/nodes/pve1/qemu/100/status/suspend');
    no('POST', '/nodes/pve1/qemu/100/migrate');
});

test('admin and cluster-wide endpoints are not reachable', () => {
    no('GET', '/access/users');
    no('PUT', '/access/acl', { path: '/', roles: 'Administrator', users: 'x@pve' });
    no('POST', '/nodes/pve1/execute');
    no('GET', '/nodes/pve1/syslog');
    no('POST', '/nodes/pve1/termproxy'); // node shell
    no('DELETE', '/nodes/pve1/qemu/100');
    no('GET', '/cluster/backup');
});

test('wrong methods are refused', () => {
    no('DELETE', '/cluster/resources');
    no('GET', '/nodes/pve1/qemu/100/status/start');
    no('PUT', '/nodes/pve1/lxc/102/config', { ide2: 'none,media=cdrom' });
});

test('only CD drive keys may be changed in a VM config', () => {
    ok('PUT', '/nodes/pve1/qemu/100/config', { ide2: 'local:iso/a.iso,media=cdrom', digest: 'abc' });
    ok('PUT', '/nodes/pve1/qemu/100/config', { sata3: 'none,media=cdrom' });
    no('PUT', '/nodes/pve1/qemu/100/config', { memory: '65536' });
    no('PUT', '/nodes/pve1/qemu/100/config', { ide2: 'x', hookscript: 'local:snippets/x.sh' });
    no('PUT', '/nodes/pve1/qemu/100/config', { args: '-x' });
    no('PUT', '/nodes/pve1/qemu/100/config', { ide9: 'x' });
});

test('VM creation is only possible as a restore', () => {
    ok('POST', '/nodes/pve1/qemu', { vmid: 100, archive: 'backup:backup/x.vma.zst', force: 1 });
    no('POST', '/nodes/pve1/qemu', { vmid: 100 });
    no('POST', '/nodes/pve1/qemu', { vmid: 100, archive: 'x' }); // force missing
    no('POST', '/nodes/pve1/qemu', { vmid: 100, archive: 'x', force: 1, memory: 4096 });
    no('POST', '/nodes/pve1/lxc', { vmid: 200, ostemplate: 'x', force: 1 }); // restore missing
    ok('POST', '/nodes/pve1/lxc', { vmid: 200, ostemplate: 'x', restore: 1, force: 1 });
});

test('undefined parameters are ignored, unknown ones refused', () => {
    ok('POST', '/nodes/pve1/qemu/100/snapshot', { snapname: 'a1', description: undefined });
    no('POST', '/nodes/pve1/qemu/100/snapshot', { snapname: 'a1', extra: 'x' });
    no('POST', '/nodes/pve1/qemu/100/snapshot', {});
});

test('path tricks cannot widen a match', () => {
    no('GET', '/nodes/pve1/qemu/100/status/current/../../../../access/users');
    no('GET', '/nodes/pve1/qemu/100/../101/config');
    no('GET', '/nodes//qemu/100/config');
    no('GET', '/nodes/pve1/qemu/100/config?x=1');
    no('GET', '/nodes/pve1/qemu/100%2Fconfig');
    no('GET', '/nodes/pve 1/qemu/100/config');
    no('GET', '/nodes/pve1/qemu/10/config'); // vmid below 100
    no('GET', '/nodes/-pve/qemu/100/config');
});

test('task paths need a UPID', () => {
    ok('GET', '/nodes/pve1/tasks/UPID:pve1:00001234:0000ABCD:6750ABCD:qmstart:100:alice@pve:/status');
    no('GET', '/nodes/pve1/tasks/whatever/status');
    no('DELETE', '/nodes/pve1/tasks/UPID:pve1:00001234:0000ABCD:6750ABCD:qmstart:100:alice@pve:');
});

test('every rule is anchored', () => {
    for (const rule of RULES) {
        assert.ok(rule.path.source.startsWith('^') && rule.path.source.endsWith('$'), rule.name);
    }
});
