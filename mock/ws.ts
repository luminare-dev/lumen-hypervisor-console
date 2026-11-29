// Minimal RFC 6455 server side for the mock: handshake, frame parsing (masked client frames),
// unmasked server frames. Enough for noVNC and xterm.js against the mock; not for production.

import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

export function acceptKey(key: string): string {
    return createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}

export function frame(opcode: number, payload: Buffer, mask: Buffer | null = null): Buffer {
    const len = payload.length;
    const maskBit = mask ? 0x80 : 0;
    let header: Buffer;
    if (len < 126) header = Buffer.from([0x80 | opcode, maskBit | len]);
    else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = maskBit | 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = maskBit | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    if (!mask) return Buffer.concat([header, payload]);
    const body = Buffer.alloc(len);
    for (let i = 0; i < len; i++) body[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    return Buffer.concat([header, mask, body]);
}

export interface Message {
    opcode: number;
    data: Buffer;
}

/** Parses frames from a byte stream; returns the complete messages and keeps the rest buffered. */
export class FrameReader {
    private buf = Buffer.alloc(0);
    private parts: Buffer[] = [];
    private partOpcode = 0;
    readonly requireMask: boolean;

    constructor(requireMask = true) {
        this.requireMask = requireMask;
    }

    push(chunk: Buffer): Message[] {
        this.buf = Buffer.concat([this.buf, chunk]);
        const out: Message[] = [];
        for (;;) {
            if (this.buf.length < 2) break;
            const b0 = this.buf[0] ?? 0;
            const b1 = this.buf[1] ?? 0;
            const fin = (b0 & 0x80) !== 0;
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            if (this.requireMask && !masked) throw new Error('client frame not masked');
            let len = b1 & 0x7f;
            let off = 2;
            if (len === 126) {
                if (this.buf.length < 4) break;
                len = this.buf.readUInt16BE(2);
                off = 4;
            } else if (len === 127) {
                if (this.buf.length < 10) break;
                len = Number(this.buf.readBigUInt64BE(2));
                off = 10;
            }
            const maskLen = masked ? 4 : 0;
            if (this.buf.length < off + maskLen + len) break;
            const mask = masked ? this.buf.subarray(off, off + 4) : null;
            const payload = Buffer.from(this.buf.subarray(off + maskLen, off + maskLen + len));
            if (mask) for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
            this.buf = this.buf.subarray(off + maskLen + len);
            if (opcode === 0) {
                this.parts.push(payload);
                if (fin) {
                    out.push({ opcode: this.partOpcode, data: Buffer.concat(this.parts) });
                    this.parts = [];
                }
            } else if (!fin) {
                this.partOpcode = opcode;
                this.parts = [payload];
            } else out.push({ opcode, data: payload });
        }
        return out;
    }
}

export interface WsConnection {
    socket: Duplex;
    send(data: Buffer | string): void;
    close(): void;
    onMessage(handler: (data: Buffer, binary: boolean) => void): void;
}

/** Completes the handshake and returns a connection. Answers ping and close frames itself. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): WsConnection {
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .map((s) => s.trim());
    const lines = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    ];
    if (protocols.includes('binary')) lines.push('Sec-WebSocket-Protocol: binary');
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    const reader = new FrameReader(true);
    let handler: (data: Buffer, binary: boolean) => void = () => {};
    const conn: WsConnection = {
        socket,
        send(data) {
            if (socket.destroyed) return;
            socket.write(typeof data === 'string' ? frame(1, Buffer.from(data)) : frame(2, data));
        },
        close() {
            if (!socket.destroyed) socket.end(frame(8, Buffer.from([0x03, 0xe8])));
        },
        onMessage(h) {
            handler = h;
        },
    };
    const onData = (chunk: Buffer) => {
        let messages: Message[];
        try {
            messages = reader.push(chunk);
        } catch {
            socket.destroy();
            return;
        }
        for (const m of messages) {
            if (m.opcode === 8) conn.close();
            else if (m.opcode === 9) socket.write(frame(10, m.data));
            else if (m.opcode === 1 || m.opcode === 2) handler(m.data, m.opcode === 2);
        }
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
    if (head.length > 0) setImmediate(() => onData(head));
    return conn;
}
