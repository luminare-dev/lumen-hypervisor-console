import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { SessionStore, cookieName, parseCookieValue, readCookies, seal, serializeCookie, unseal } from '../../src/server/session.ts';

const secret = { ticket: 'PVE:alice@pve:6750ABCD::sig', pveCsrf: '6750ABCD:token' };

test('seal and unseal round-trip; the id is bound as associated data', () => {
    const key = randomBytes(32);
    const sealed = seal(key, 'id-1', secret);
    assert.deepEqual(unseal(key, 'id-1', sealed), secret);
    assert.equal(unseal(key, 'id-2', sealed), null);
    assert.equal(unseal(randomBytes(32), 'id-1', sealed), null);
    const tampered = { ...sealed, data: Buffer.from(sealed.data) };
    tampered.data[0] = (tampered.data[0] ?? 0) ^ 1;
    assert.equal(unseal(key, 'id-1', tampered), null);
});

test('the ticket is not stored in clear text', () => {
    const store = new SessionStore({ idleMs: 60_000, maxMs: 3_600_000, tfaMs: 60_000 });
    const { cookie } = store.create('session', 'alice@pve', secret);
    const dump = JSON.stringify([...(store as unknown as { entries: Map<string, unknown> }).entries.values()]);
    assert.ok(!dump.includes('alice@pve:6750ABCD'));
    assert.ok(!cookie.includes('PVE:'));
});

test('a cookie with the right id but another key does not open or remove the session', () => {
    const store = new SessionStore({ idleMs: 60_000, maxMs: 3_600_000, tfaMs: 60_000 });
    const { cookie } = store.create('session', 'alice@pve', secret);
    const [id] = cookie.split('.');
    const forged = `${id}.${randomBytes(32).toString('base64url')}`;
    assert.equal(store.open(forged, 'session'), null);
    assert.ok(store.open(cookie, 'session'));
});

test('idle and absolute expiry', () => {
    let now = 1_000_000;
    const store = new SessionStore({ idleMs: 1000, maxMs: 5000, tfaMs: 500, now: () => now });
    const { cookie } = store.create('session', 'alice@pve', secret);
    now += 900;
    assert.ok(store.open(cookie, 'session'));
    now += 900;
    assert.ok(store.open(cookie, 'session'), 'touch keeps it alive');
    now += 1100;
    assert.equal(store.open(cookie, 'session'), null, 'idle too long');
    assert.equal(store.size, 0);

    const b = store.create('session', 'bob@pam', secret);
    for (let i = 0; i < 6; i++) {
        now += 900;
        store.open(b.cookie, 'session');
    }
    assert.equal(store.open(b.cookie, 'session'), null, 'absolute maximum');
});

test('kinds are separate: a TFA cookie is not a session', () => {
    const store = new SessionStore({ idleMs: 60_000, maxMs: 3_600_000, tfaMs: 60_000 });
    const { cookie } = store.create('tfa', 'bob@pam', secret);
    assert.equal(store.open(cookie, 'session'), null);
    assert.ok(store.open(cookie, 'tfa'));
});

test('update re-encrypts and records the renewal time', () => {
    let now = 0;
    const store = new SessionStore({ idleMs: 60_000, maxMs: 3_600_000, tfaMs: 60_000, now: () => now });
    const { cookie } = store.create('session', 'alice@pve', secret);
    const s = store.open(cookie, 'session');
    assert.ok(s);
    now = 5000;
    store.update(s, { ticket: 'new', pveCsrf: 'c' });
    const again = store.open(cookie, 'session');
    assert.equal(again?.secret.ticket, 'new');
    assert.equal(again?.meta.ticketIssuedAt, 5000);
});

test('ending a session calls onEnd', () => {
    const store = new SessionStore({ idleMs: 60_000, maxMs: 3_600_000, tfaMs: 60_000 });
    const ended: string[] = [];
    store.onEnd = (id) => ended.push(id);
    const { id } = store.create('session', 'alice@pve', secret);
    store.destroy(id);
    assert.deepEqual(ended, [id]);
});

test('cookie format and attributes', () => {
    assert.equal(parseCookieValue('short.x'), null);
    assert.equal(cookieName('sid', true), '__Host-lumen_sid');
    assert.equal(cookieName('sid', false), 'lumen_sid');
    const c = serializeCookie('__Host-lumen_sid', 'v', { secure: true });
    assert.match(c, /HttpOnly/);
    assert.match(c, /SameSite=Strict/);
    assert.match(c, /Secure/);
    assert.match(c, /Path=\//);
    assert.doesNotMatch(c, /Domain/);
    assert.equal(readCookies('a=1; b=2; a=3').get('a'), '1');
});
