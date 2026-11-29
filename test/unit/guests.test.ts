import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    capsFromPermissions,
    cdromDrives,
    filterGuests,
    hardwareFromConfig,
    parseUpid,
    tasksForGuests,
} from '../../src/server/guests.ts';
import { parseTfaChallenge } from '../../src/server/pve.ts';
import { PATTERNS } from '../../src/server/validate.ts';

const res = (vmid: number, pool?: string, extra: Record<string, unknown> = {}) => ({
    id: `qemu/${vmid}`,
    type: 'qemu',
    vmid,
    node: 'pve1',
    name: `vm${vmid}`,
    status: 'running',
    pool,
    ...extra,
});

test('pool scope keeps only pool members', () => {
    const list = [res(100, 'customer-a'), res(105), res(200, 'customer-b')];
    assert.deepEqual(filterGuests(list, { scope: 'pool', pools: null }).map((g) => g.vmid), [100, 200]);
    assert.deepEqual(filterGuests(list, { scope: 'all', pools: null }).map((g) => g.vmid), [100, 105, 200]);
    assert.deepEqual(filterGuests(list, { scope: 'pool', pools: ['customer-b'] }).map((g) => g.vmid), [200]);
});

test('templates, storages, nodes and malformed entries are dropped', () => {
    const list = [
        res(100, 'a'),
        res(101, 'a', { template: 1 }),
        { type: 'storage', id: 'storage/pve1/local', node: 'pve1' },
        { type: 'node', node: 'pve1' },
        res(99, 'a'),
        res(102, 'a', { node: '../x' }),
        { ...res(103, 'a'), type: 'openvz' },
        'junk',
        null,
        res(100, 'a'), // duplicate
    ];
    assert.deepEqual(filterGuests(list, { scope: 'pool', pools: null }).map((g) => g.vmid), [100]);
    assert.deepEqual(filterGuests({ not: 'a list' }, { scope: 'all', pools: null }), []);
});

test('capabilities come from the permission answer for exactly this guest', () => {
    const caps = capsFromPermissions({ '/vms/100': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Console': 1 } }, 100);
    assert.equal(caps.power, true);
    assert.equal(caps.console, true);
    assert.equal(caps.snapshot, false);
    assert.equal(capsFromPermissions({ '/vms/101': { 'VM.PowerMgmt': 1 } }, 100).power, false);
    assert.equal(capsFromPermissions(null, 100).audit, false);
});

test('hardware view from a VM and a container config', () => {
    const vm = hardwareFromConfig(
        {
            cores: 2,
            sockets: 1,
            memory: '4096',
            cpu: 'host',
            scsi0: 'local-lvm:vm-100-disk-0,iothread=1,size=32G',
            ide2: 'local:iso/debian.iso,media=cdrom',
            net0: 'virtio=BC:24:11:00:64:01,bridge=vmbr0,firewall=1',
            cipassword: '**********',
        },
        'qemu',
    );
    assert.equal(vm.memory, 4096);
    assert.deepEqual(vm.disks.map((d) => [d.key, d.media, d.size]), [['ide2', 'cdrom', ''], ['scsi0', 'disk', '32G']]);
    assert.deepEqual(vm.nets[0], { key: 'net0', model: 'virtio', mac: 'BC:24:11:00:64:01', bridge: 'vmbr0', firewall: true, ip: '' });
    assert.ok(!JSON.stringify(vm).includes('*****'));
    const ct = hardwareFromConfig({ cores: 1, memory: 1024, swap: 512, rootfs: 'local-lvm:subvol-102-disk-0,size=8G', net0: 'name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:66:02,ip=dhcp,type=veth' }, 'lxc');
    assert.equal(ct.swap, 512);
    assert.equal(ct.nets[0]?.model, 'eth0');
    assert.equal(ct.nets[0]?.ip, 'dhcp');
});

test('CD drives are the drives with media=cdrom', () => {
    assert.deepEqual(
        cdromDrives({ ide2: 'none,media=cdrom', sata1: 'local:iso/x.iso,media=cdrom', scsi0: 'local-lvm:vm-1,size=1G', ide0: 'local:iso/y.iso' }),
        [{ key: 'ide2', volid: '' }, { key: 'sata1', volid: 'local:iso/x.iso' }],
    );
});

test('tasks are kept only for visible guests', () => {
    const upid = (id: string, user = 'alice@pve') => `UPID:pve1:00001234:0000ABCD:6750ABCD:qmstart:${id}:${user}:`;
    const list = [
        { upid: upid('100'), id: '100', starttime: 2, status: 'OK', endtime: 3 },
        { upid: upid('900', 'root@pam'), id: '900', starttime: 3 },
        { upid: 'bad', id: '100' },
    ];
    const tasks = tasksForGuests(list, new Set([100]));
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]?.ok, true);
    assert.deepEqual(parseUpid(upid('100')), { node: 'pve1', type: 'qmstart', id: '100', user: 'alice@pve' });
});

test('TFA challenge parsing', () => {
    const ticket = `PVE:!tfa!${encodeURIComponent(JSON.stringify({ totp: true, recovery: [1, 1] }))}:6750ABCD::sig`;
    assert.deepEqual(parseTfaChallenge(ticket), { totp: true, recovery: true, yubico: false, webauthn: false });
    assert.equal(parseTfaChallenge('PVE:alice@pve:6750ABCD::sig'), null);
});

test('input patterns', () => {
    assert.ok(PATTERNS.backupVolid.test('backup:backup/vzdump-qemu-100-2026_11_27-02_00_00.vma.zst'));
    assert.ok(PATTERNS.backupVolid.test('pbs:backup/vm/100/2026-11-27T02:00:00Z'));
    assert.ok(!PATTERNS.backupVolid.test('local:iso/x.iso'));
    assert.ok(PATTERNS.isoVolid.test('local:iso/debian-13.2.0-amd64-netinst.iso'));
    assert.ok(!PATTERNS.isoVolid.test('local:iso/../../etc/passwd.iso'));
    assert.ok(!PATTERNS.snapshot.test('a'));
    assert.ok(!PATTERNS.snapshot.test('1abc'));
    assert.ok(PATTERNS.snapshot.test('before-upgrade'));
    assert.ok(!PATTERNS.username.test('alice@pve'));
});
