import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { totp } from '../../mock/totp.ts';
import { Client, startHarness, waitFor } from '../helpers.ts';
import type { Harness } from '../helpers.ts';

let h: Harness;
before(async () => {
    h = await startHarness();
});
after(async () => {
    await h.close();
});

const alice = async () => {
    const c = new Client(h.base);
    const r = await c.login('alice', 'alice-demo-pass', 'pve');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return c;
};

const waitTask = async (c: Client, upid: string) => {
    let last: any;
    await waitFor(async () => {
        last = await c.req('GET', `/api/tasks/${encodeURIComponent(upid)}`);
        return last.status === 200 && last.json.task && !last.json.task.running;
    });
    return last.json;
};

describe('login', () => {
    test('realms: only password realms are offered', async () => {
        const r = await new Client(h.base).req('GET', '/api/realms');
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.map((x: any) => x.realm), ['pam', 'pve']);
    });

    test('a good login sets an HttpOnly SameSite=Strict cookie and no ticket reaches the browser', async () => {
        const c = new Client(h.base);
        const r = await c.req('POST', '/api/login', { username: 'alice', password: 'alice-demo-pass', realm: 'pve' });
        assert.equal(r.status, 200);
        assert.equal(r.json.status, 'ok');
        assert.equal(r.json.session.user, 'alice@pve');
        const cookie = r.headers.getSetCookie().join('\n');
        assert.match(cookie, /lumen_sid=/);
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /SameSite=Strict/);
        assert.ok(!JSON.stringify(r.json).includes('PVE:'));
        assert.ok(!cookie.includes('PVE:'));
        assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    });

    test('a wrong password is a generic 401 and is audited', async () => {
        const r = await new Client(h.base).login('alice', 'nope', 'pve');
        assert.equal(r.status, 401);
        assert.equal(r.json.message, 'login failed');
        assert.ok(h.audit.some((l) => l.includes('"action":"login"') && l.includes('"result":"fail"')));
        assert.ok(!h.audit.join('\n').includes('nope'), 'passwords never reach the audit log');
    });

    test('realms that are not offered are refused before PVE is asked', async () => {
        const before = h.mock.logins;
        const r = await new Client(h.base).login('alice', 'x', 'sso');
        assert.equal(r.status, 400);
        assert.equal(h.mock.logins, before);
    });

    test('TOTP second factor', async () => {
        const c = new Client(h.base);
        const first = await c.login('bob', 'bob-demo-pass', 'pam');
        assert.equal(first.status, 200);
        assert.deepEqual(first.json, { status: 'tfa', methods: ['totp', 'recovery'] });
        assert.ok(c.cookies.has('lumen_tfa'));
        assert.equal((await c.req('GET', '/api/session')).status, 401, 'no session before the second factor');
        const wrong = await c.req('POST', '/api/login/tfa', { method: 'totp', code: '000000' });
        assert.equal(wrong.status, 401);
        const ok = await c.req('POST', '/api/login/tfa', { method: 'totp', code: totp('JBSWY3DPEHPK3PXP') });
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
        assert.equal(ok.json.session.user, 'bob@pam');
        assert.ok(!c.cookies.has('lumen_tfa'));
    });

    test('recovery key second factor', async () => {
        const c = new Client(h.base);
        await c.login('bob', 'bob-demo-pass', 'pam');
        const ok = await c.req('POST', '/api/login/tfa', { method: 'recovery', code: 'a1b2-c3d4-e5f6' });
        assert.equal(ok.status, 200);
    });

    test('too many wrong codes end the pending login', async () => {
        const c = new Client(h.base);
        await c.login('bob', 'bob-demo-pass', 'pam');
        let last = 0;
        for (let i = 0; i < 6; i++) last = (await c.req('POST', '/api/login/tfa', { method: 'totp', code: '111111' })).status;
        assert.equal(last, 429);
        const after = await c.req('POST', '/api/login/tfa', { method: 'totp', code: totp('JBSWY3DPEHPK3PXP') });
        assert.equal(after.status, 401);
    });

    test('WebAuthn-only accounts get a clear message', async () => {
        const r = await new Client(h.base).login('dave', 'dave-demo-pass', 'pve');
        assert.equal(r.status, 403);
        assert.match(r.json.message, /WebAuthn/);
    });

    test('repeated failures lock the user for a while', async () => {
        const c = new Client(h.base);
        let status = 0;
        for (let i = 0; i < 8; i++) status = (await c.login('carol', 'wrong', 'pve')).status;
        assert.equal(status, 429);
        assert.equal((await c.login('carol', 'carol-demo-pass', 'pve')).status, 429);
        h.app.limiter.reset('login-user:carol@pve');
    });

    test('logout ends the session on the server', async () => {
        const c = await alice();
        const cookie = c.cookieHeader();
        assert.equal((await c.req('POST', '/api/logout', {})).status, 200);
        const reuse = await fetch(`${h.base}/api/guests`, { headers: { Cookie: cookie } });
        assert.equal(reuse.status, 401);
    });

    test('the ticket is renewed in the background', async () => {
        const c = await alice();
        const sid = c.cookies.get('lumen_sid') ?? '';
        const s = h.app.store.open(sid, 'session');
        assert.ok(s);
        s.meta.ticketIssuedAt = 0;
        const before = h.mock.renewals;
        assert.equal((await c.req('GET', '/api/guests')).status, 200);
        assert.equal(h.mock.renewals, before + 1);
        assert.equal((await c.req('GET', '/api/guests')).status, 200);
        assert.equal(h.mock.renewals, before + 1, 'only once per interval');
    });
});

describe('CSRF and origin', () => {
    test('writes need the CSRF header', async () => {
        const c = await alice();
        const r = await c.req('POST', '/api/guests/100/power', { action: 'reboot', confirm: true }, { 'X-CSRF-Token': 'wrong' });
        assert.equal(r.status, 403);
        assert.match(r.json.message, /CSRF/);
    });

    test('writes from another origin are refused', async () => {
        const c = await alice();
        c.origin = 'https://evil.example';
        assert.equal((await c.req('POST', '/api/logout', {})).status, 403);
        c.origin = '';
        assert.equal((await c.req('POST', '/api/logout', {})).status, 403, 'missing Origin');
    });

    test('cross-site fetch metadata is refused', async () => {
        const c = await alice();
        const r = await c.req('POST', '/api/logout', {}, { 'Sec-Fetch-Site': 'cross-site' });
        assert.equal(r.status, 403);
    });

    test('bodies must be JSON', async () => {
        const c = await alice();
        const r = await fetch(`${h.base}/api/guests/100/power`, {
            method: 'POST',
            headers: { Cookie: c.cookieHeader(), Origin: h.base, 'X-CSRF-Token': c.csrf, 'Content-Type': 'text/plain' },
            body: 'action=stop',
        });
        assert.equal(r.status, 415);
    });
});

describe('permissions', () => {
    test('each user sees only guests in pools they have rights on', async () => {
        const a = await alice();
        const list = (await a.req('GET', '/api/guests')).json.map((g: any) => g.vmid);
        assert.deepEqual(list.sort(), [100, 101, 102]);
        const c = new Client(h.base);
        await c.login('carol', 'carol-demo-pass', 'pve');
        assert.deepEqual((await c.req('GET', '/api/guests')).json.map((g: any) => g.vmid).sort(), [100, 101, 102]);
    });

    test('guests outside the visible list are 404, even with a direct ACL', async () => {
        const a = await alice();
        assert.equal((await a.req('GET', '/api/guests/105')).status, 404);
        assert.equal((await a.req('GET', '/api/guests/200')).status, 404);
        assert.equal((await a.req('POST', '/api/guests/900/power', { action: 'stop', confirm: true })).status, 404);
    });

    test('capabilities reflect PVE roles', async () => {
        const a = await alice();
        const d = (await a.req('GET', '/api/guests/100')).json;
        assert.equal(d.caps.power, true);
        assert.equal(d.caps.snapshot, true);
        const c = new Client(h.base);
        await c.login('carol', 'carol-demo-pass', 'pve');
        const dc = (await c.req('GET', '/api/guests/100')).json;
        assert.equal(dc.caps.audit, true);
        assert.equal(dc.caps.power, false);
    });

    test('a read-only user gets PVE\'s 403 for actions, with the reason', async () => {
        const c = new Client(h.base);
        await c.login('carol', 'carol-demo-pass', 'pve');
        const r = await c.req('POST', '/api/guests/100/power', { action: 'reboot', confirm: true });
        assert.equal(r.status, 403);
        assert.match(r.json.message, /VM\.PowerMgmt/);
        assert.ok(h.audit.some((l) => l.includes('"result":"denied"') && l.includes('carol@pve')));
    });

    test('PVEVMUser has no snapshots', async () => {
        const b = new Client(h.base);
        await b.login('bob', 'bob-demo-pass', 'pam');
        await b.req('POST', '/api/login/tfa', { method: 'totp', code: totp('JBSWY3DPEHPK3PXP') }).then((r) => (b.csrf = r.json.session?.csrf ?? ''));
        const r = await b.req('POST', '/api/guests/200/snapshots', { name: 'try-it' });
        assert.equal(r.status, 403);
    });
});

describe('guest actions', () => {
    test('power actions need confirm and run as tasks', async () => {
        const a = await alice();
        assert.equal((await a.req('POST', '/api/guests/101/power', { action: 'start' })).status, 400);
        assert.equal((await a.req('POST', '/api/guests/101/power', { action: 'hibernate', confirm: true })).status, 400);
        assert.equal((await a.req('POST', '/api/guests/102/power', { action: 'reset', confirm: true })).status, 400);
        const r = await a.req('POST', '/api/guests/101/power', { action: 'start', confirm: true });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.match(r.json.upid, /^UPID:pve2:/);
        const done = await waitTask(a, r.json.upid);
        assert.equal(done.task.ok, true);
        assert.ok(done.log.includes('TASK OK'));
        assert.equal((await a.req('GET', '/api/guests/101')).json.status, 'running');
        const again = await a.req('POST', '/api/guests/101/power', { action: 'start', confirm: true });
        assert.equal(again.status, 409);
        assert.match(again.json.message, /already running/);
    });

    test('rrd, hardware and task list', async () => {
        const a = await alice();
        const rrd = await a.req('GET', '/api/guests/100/rrd?timeframe=day');
        assert.equal(rrd.status, 200);
        assert.equal(rrd.json.length, 70);
        assert.equal((await a.req('GET', '/api/guests/100/rrd?timeframe=decade')).status, 400);
        const hw = (await a.req('GET', '/api/guests/100/hardware')).json;
        assert.equal(hw.cores, 2);
        assert.ok(hw.disks.some((d: any) => d.key === 'scsi0'));
        const tasks = (await a.req('GET', '/api/guests/100/tasks')).json;
        assert.ok(tasks.length >= 2);
        assert.ok(tasks.every((t: any) => t.id === '100'));
    });

    test('a task of a hidden guest cannot be read', async () => {
        const a = await alice();
        const hidden = h.mock.tasks.find((t) => t.id === '900');
        assert.ok(hidden);
        assert.equal((await a.req('GET', `/api/tasks/${encodeURIComponent(hidden.upid)}`)).status, 404);
    });

    test('snapshots: create, typed rollback, typed delete', async () => {
        const a = await alice();
        assert.equal((await a.req('POST', '/api/guests/102/snapshots', { name: '1bad' })).status, 400);
        const c = await a.req('POST', '/api/guests/102/snapshots', { name: 'pre-test', description: 'from the test' });
        assert.equal(c.status, 200);
        await waitTask(a, c.json.upid);
        const list = (await a.req('GET', '/api/guests/102/snapshots')).json;
        assert.deepEqual(list.map((s: any) => s.name), ['pre-test']);
        assert.equal((await a.req('POST', '/api/guests/102/snapshots/pre-test/rollback', { confirm: 'pre' })).status, 400);
        const rb = await a.req('POST', '/api/guests/102/snapshots/pre-test/rollback', { confirm: 'pre-test' });
        assert.equal(rb.status, 200);
        await waitTask(a, rb.json.upid);
        const del = await a.req('DELETE', '/api/guests/102/snapshots/pre-test', { confirm: 'pre-test' });
        assert.equal(del.status, 200);
        await waitTask(a, del.json.upid);
        assert.deepEqual((await a.req('GET', '/api/guests/102/snapshots')).json, []);
    });

    test('backups: list, start on an allowed storage, restore only when stopped and typed', async () => {
        const a = await alice();
        const b = (await a.req('GET', '/api/guests/100/backups')).json;
        assert.deepEqual(b.storages.map((s: any) => s.storage), ['backup']);
        assert.equal(b.backups.length, 2);
        assert.ok(b.backups.every((x: any) => x.volid.includes('-100-')));
        assert.equal((await a.req('POST', '/api/guests/100/backups', { storage: 'local' })).status, 400);
        const start = await a.req('POST', '/api/guests/100/backups', { storage: 'backup', mode: 'snapshot' });
        assert.equal(start.status, 200);
        await waitTask(a, start.json.upid);
        assert.equal((await a.req('GET', '/api/guests/100/backups')).json.backups.length, 3);

        const volid = b.backups[0].volid;
        const other = (await a.req('GET', '/api/guests/101/backups')).json.backups[0].volid;
        assert.equal((await a.req('POST', '/api/guests/100/restore', { volid, confirm: '100' })).status, 409, 'running');
        await waitTask(a, (await a.req('POST', '/api/guests/100/power', { action: 'stop', confirm: true })).json.upid);
        assert.equal((await a.req('POST', '/api/guests/100/restore', { volid, confirm: 'web-a' })).status, 400, 'typed vmid');
        assert.equal((await a.req('POST', '/api/guests/100/restore', { volid: other, confirm: '100' })).status, 400, 'other guest');
        const rs = await a.req('POST', '/api/guests/100/restore', { volid, confirm: '100' });
        assert.equal(rs.status, 200, JSON.stringify(rs.json));
        await waitTask(a, rs.json.upid);
        await waitTask(a, (await a.req('POST', '/api/guests/100/power', { action: 'start', confirm: true })).json.upid);
    });

    test('ISO mount and eject', async () => {
        const a = await alice();
        const m = (await a.req('GET', '/api/guests/101/media')).json;
        assert.deepEqual(m.drives, [{ key: 'ide2', volid: '' }]);
        assert.equal(m.isos.length, 3);
        assert.equal((await a.req('POST', '/api/guests/101/media', { drive: 'scsi0', volid: m.isos[0].volid })).status, 400);
        assert.equal((await a.req('POST', '/api/guests/101/media', { drive: 'ide2', volid: 'local:iso/missing.iso' })).status, 400);
        assert.equal((await a.req('POST', '/api/guests/101/media', { drive: 'ide2', volid: m.isos[0].volid })).status, 200);
        assert.equal((await a.req('GET', '/api/guests/101/media')).json.drives[0].volid, m.isos[0].volid);
        assert.equal((await a.req('POST', '/api/guests/101/media', { drive: 'ide2', volid: '' })).status, 200);
        assert.equal((await a.req('GET', '/api/guests/101/media')).json.drives[0].volid, '');
    });
});

describe('features switch', () => {
    test('turned-off features are 404', async () => {
        const off = await startHarness({ LUMEN_FEATURES: 'console' });
        try {
            const c = new Client(off.base);
            await c.login('alice', 'alice-demo-pass', 'pve');
            assert.equal((await c.req('GET', '/api/guests/100/snapshots')).status, 404);
            assert.equal((await c.req('GET', '/api/guests/100/backups')).status, 404);
            assert.equal((await c.req('GET', '/api/guests/100')).status, 200);
        } finally {
            await off.close();
        }
    });

    test('scope all shows directly granted guests too', async () => {
        const all = await startHarness({ LUMEN_GUEST_SCOPE: 'all' });
        try {
            const c = new Client(all.base);
            await c.login('alice', 'alice-demo-pass', 'pve');
            assert.deepEqual((await c.req('GET', '/api/guests')).json.map((g: any) => g.vmid).sort(), [100, 101, 102, 105]);
        } finally {
            await all.close();
        }
    });
});
