import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { expect, it, vi } from 'vitest';
import { attachWs } from '../src/ws/index.js';
import { hub } from '../src/ws/hub.js';

const server = new EventEmitter();
vi.mock('ws', () => ({ WebSocketServer: class { constructor() { return server; } } }));
vi.mock('../src/auth/sessions.js', () => ({ verifySession: () => ({ id: 'member' }), sha256: vi.fn() }));
vi.mock('../src/ws/hub.js', () => ({ hub: { register: vi.fn(), unregister: vi.fn(), broadcast: vi.fn() } }));
vi.mock('../src/db.js', () => ({ db: { prepare: () => ({ get: () => ({ nick: 'Member' }) }) } }));
vi.mock('../src/lib/access.js', () => ({ memberRole: (id: string) => id === 'community' ? 'member' : null }));
vi.mock('../src/lib/social.js', () => ({}));

it('relays signed heads only to member communities and binds signer to socket identity', () => {
  attachWs({ server } as unknown as FastifyInstance);
  const socket = Object.assign(new EventEmitter(), { send: vi.fn() });
  server.emit('connection', socket, { headers: {} });
  try {
    socket.emit('message', JSON.stringify({ type: 'auth', token: randomUUID() }));
    const hash = 'a'.repeat(64);
    const { privateKey } = generateKeyPairSync('ed25519');
    const signature = sign(null, Buffer.from(`pgv-keylog-gossip:v1|42|${hash}`), privateKey).toString('base64');
    const frame = { type: 'keylog_head', id: 42, hash, signature, signer_id: 'member' };
    socket.emit('message', JSON.stringify({ ...frame, extra: 'discard', from: 'other', communities: ['community', 'outside'] }));
    expect(hub.broadcast).toHaveBeenCalledExactlyOnceWith('community', {
      ...frame, community_id: 'community', from: 'member',
    });
    const max = { ...frame, signature: 's'.repeat(256) };
    socket.emit('message', JSON.stringify({ ...max, communities: ['community'] }));
    expect(hub.broadcast).toHaveBeenNthCalledWith(2, 'community', {
      ...max, community_id: 'community', from: 'member',
    });
    for (const invalid of [{ signature: 's'.repeat(257) }, { signature: 42 }, { signer_id: 42 }, { signer_id: 's'.repeat(129) }]) {
      vi.mocked(hub.broadcast).mockClear();
      socket.emit('message', JSON.stringify({ ...frame, ...invalid, communities: ['community'] }));
      expect(hub.broadcast).toHaveBeenCalledExactlyOnceWith('community', {
        type: 'keylog_head', id: 42, hash, from: 'member', community_id: 'community',
      });
    }
    socket.emit('message', JSON.stringify({ ...frame, signer_id: 'other', communities: ['community'] }));
    expect(hub.broadcast).toHaveBeenLastCalledWith('community', {
      type: 'keylog_head', id: 42, hash, from: 'member', community_id: 'community',
    });
  } finally {
    socket.emit('close');
    server.emit('close');
  }
});
