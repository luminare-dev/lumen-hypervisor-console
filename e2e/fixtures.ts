import { createHmac } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export const BOB_TOTP = 'JBSWY3DPEHPK3PXP';

/** RFC 6238 code for the mock's TOTP user (same algorithm as mock/totp.ts). */
export function totp(secret: string, timeMs = Date.now()): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (const ch of secret) {
        value = (value << 5) | alphabet.indexOf(ch);
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(Math.floor(timeMs / 30_000)));
    const mac = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
    const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
    return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export async function login(page: Page, user: string, password: string, realm: 'pve' | 'pam' = 'pve') {
    await page.goto('/');
    await page.getByLabel('User name').fill(user);
    await page.getByLabel('Password').fill(password);
    await page.getByLabel('Realm').selectOption(realm);
    await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function loginAlice(page: Page) {
    await login(page, 'alice', 'alice-demo-pass');
    await expect(page.getByTestId('guest-list')).toBeVisible();
}

export async function loginCarol(page: Page) {
    await login(page, 'carol', 'carol-demo-pass');
    await expect(page.getByTestId('guest-list')).toBeVisible();
}
