import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/server/config.ts';

const base = { LUMEN_PUBLIC_URL: 'https://console.example.com', PVE_URL: 'https://pve.example.com:8006' };

test('defaults', () => {
    const c = loadConfig(base);
    assert.equal(c.listenHost, '127.0.0.1');
    assert.equal(c.listenPort, 8080);
    assert.equal(c.guestScope, 'pool');
    assert.equal(c.secureCookies, true);
    assert.equal(c.publicOrigin, 'https://console.example.com');
    assert.ok(c.features.has('restore'));
});

test('plain http needs the explicit test switch', () => {
    assert.throws(() => loadConfig({ ...base, PVE_URL: 'http://pve:8006' }), ConfigError);
    assert.throws(() => loadConfig({ ...base, LUMEN_PUBLIC_URL: 'http://console' }), ConfigError);
    assert.ok(loadConfig({ ...base, PVE_URL: 'http://pve:8006', LUMEN_DEV_ALLOW_HTTP: 'true' }));
});

test('every problem is reported at once', () => {
    try {
        loadConfig({ PVE_FINGERPRINT: 'nope', LUMEN_GUEST_SCOPE: 'x', LUMEN_FEATURES: 'restore,bogus' });
        assert.fail('should throw');
    } catch (err) {
        assert.ok(err instanceof ConfigError);
        const all = err.problems.join('\n');
        for (const word of ['LUMEN_PUBLIC_URL', 'PVE_URL', 'PVE_FINGERPRINT', 'LUMEN_GUEST_SCOPE', 'bogus', 'restore needs backups']) {
            assert.ok(all.includes(word), word);
        }
    }
});

test('fingerprints and lists', () => {
    const fp = Array.from({ length: 32 }, () => 'ab').join(':');
    const c = loadConfig({ ...base, PVE_FINGERPRINT: fp, LUMEN_POOLS: 'customer-a, customer-b', LUMEN_FEATURES: 'console,iso' });
    assert.deepEqual(c.pveFingerprints, [fp.toUpperCase()]);
    assert.deepEqual(c.pools, ['customer-a', 'customer-b']);
    assert.ok(!c.features.has('backups'));
    assert.throws(() => loadConfig({ ...base, PVE_URL: 'https://user:pw@pve:8006' }), ConfigError);
});
