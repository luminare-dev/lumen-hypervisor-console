// Certificate pinning against a mock PVE over https. Needs the openssl binary to make a throwaway
// self-signed certificate (present on CI runners); skipped without it.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client, startHarness } from '../helpers.ts';

let dir = '';
let cert = '';
let key = '';
let fingerprint = '';
let hasOpenssl = true;

before(() => {
    try {
        dir = mkdtempSync(join(tmpdir(), 'lumen-tls-'));
        execFileSync('openssl', [
            'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
            '-subj', '/CN=pve.test', '-addext', 'subjectAltName=IP:127.0.0.1',
            '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
        ], { stdio: 'ignore' });
        cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
        key = readFileSync(join(dir, 'key.pem'), 'utf8');
        fingerprint = new X509Certificate(cert).fingerprint256;
    } catch {
        hasOpenssl = false;
    }
});

after(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a pinned fingerprint is accepted without a CA', async (t) => {
    if (!hasOpenssl) return t.skip('openssl not available');
    const h = await startHarness({ PVE_FINGERPRINT: fingerprint }, { cert, key });
    try {
        const c = new Client(h.base);
        assert.equal((await c.login('alice', 'alice-demo-pass', 'pve')).status, 200);
    } finally {
        await h.close();
    }
});

test('a wrong fingerprint stops every request before the password is sent', async (t) => {
    if (!hasOpenssl) return t.skip('openssl not available');
    const wrong = fingerprint.replace(/^../, fingerprint.startsWith('00') ? '11' : '00');
    const h = await startHarness({ PVE_FINGERPRINT: wrong }, { cert, key });
    try {
        const before = h.mock.logins;
        const r = await new Client(h.base).login('alice', 'alice-demo-pass', 'pve');
        assert.equal(r.status, 502);
        assert.equal(h.mock.logins, before, 'the mock never saw the login');
    } finally {
        await h.close();
    }
});

test('without pin or CA a self-signed certificate is refused', async (t) => {
    if (!hasOpenssl) return t.skip('openssl not available');
    const h = await startHarness({}, { cert, key });
    try {
        assert.equal((await new Client(h.base).login('alice', 'alice-demo-pass', 'pve')).status, 502);
    } finally {
        await h.close();
    }
});

test('a CA file is accepted', async (t) => {
    if (!hasOpenssl) return t.skip('openssl not available');
    const h = await startHarness({ PVE_CA_FILE: join(dir, 'cert.pem') }, { cert, key });
    try {
        assert.equal((await new Client(h.base).login('alice', 'alice-demo-pass', 'pve')).status, 200);
    } finally {
        await h.close();
    }
});
