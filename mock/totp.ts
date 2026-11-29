// RFC 6238 TOTP (SHA-1, 6 digits, 30 s), used by the mock and by the tests to make codes.

import { createHmac } from 'node:crypto';

export function base32Decode(input: string): Buffer {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let value = 0;
    const out: number[] = [];
    for (const ch of input.replace(/=+$/, '').toUpperCase()) {
        const idx = alphabet.indexOf(ch);
        if (idx < 0) throw new Error('bad base32');
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}

export function totp(secret: string, timeMs = Date.now(), step = 30): string {
    const counter = Math.floor(timeMs / 1000 / step);
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
    const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
    const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    return String(code).padStart(6, '0');
}

export function verifyTotp(secret: string, code: string, timeMs = Date.now()): boolean {
    for (const drift of [-1, 0, 1]) if (totp(secret, timeMs + drift * 30_000) === code) return true;
    return false;
}
