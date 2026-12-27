import { createConnection } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers';

let srv: TestServer;
beforeAll(async () => { srv = await startServer(); });
afterAll(() => srv?.stop());

// Hand-built masked client frames: ws.send() would validate these locally.
function maskedFrame(firstByte: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  return Buffer.concat([
    Buffer.from([firstByte, 0x80 | payload.length]), mask,
    Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]!)),
  ]);
}

async function sendMalformedFrame(frame: Buffer): Promise<void> {
  const url = new URL(srv.baseUrl);
  const key = randomBytes(16).toString('base64');
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: url.hostname, port: Number(url.port) });
    let upgraded = false;
    let headers = Buffer.alloc(0);
    // Below server's 10-second auth timeout: only frame rejection can pass.
    const timer = setTimeout(() => fail(new Error('malformed frame did not close connection')), 5000);
    function fail(error: Error) {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    }
    socket.on('error', fail);
    socket.on('connect', () => socket.write([
      'GET /ws HTTP/1.1', `Host: ${url.host}`, 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13', '', '',
    ].join('\r\n')));
    socket.on('data', (data) => {
      if (upgraded) return;
      headers = Buffer.concat([headers, data]);
      const end = headers.indexOf('\r\n\r\n');
      if (end < 0) return;
      try {
        const response = headers.subarray(0, end).toString();
        expect(response).toMatch(/^HTTP\/1\.1 101 /);
        expect(response.toLowerCase()).toContain(`sec-websocket-accept: ${accept}`.toLowerCase());
        upgraded = true;
        socket.write(frame);
      } catch (error) { fail(error as Error); }
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (!upgraded) reject(new Error('socket closed before WebSocket upgrade'));
      else resolve();
    });
  });
}

it('K12: invalid UTF-8, reserved opcode and oversized length each leave server alive', async () => {
  const oversized = Buffer.alloc(14);
  oversized[0] = 0x82; // FIN + binary
  oversized[1] = 0xff; // masked, 64-bit length
  oversized.writeBigUInt64BE(BigInt((1 << 20) + 1), 2);
  randomBytes(4).copy(oversized, 10);
  const frames = [
    maskedFrame(0x81, Buffer.from([0xc3, 0x28])), // invalid UTF-8 continuation
    maskedFrame(0x83, Buffer.alloc(0)), // reserved data opcode 3
    oversized, // reject declared size before waiting for a payload
  ];
  for (const frame of frames) {
    await sendMalformedFrame(frame); // separate real TCP connection per case
    const health = await fetch(`${srv.baseUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
  }
  const finalHealth = await fetch(`${srv.baseUrl}/health`);
  expect(finalHealth.status).toBe(200);
  expect(await finalHealth.json()).toEqual({ ok: true });
});
