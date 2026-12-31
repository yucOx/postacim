import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import argon2 from 'argon2';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type {} from '../src/types.js';

// Exercise the real routes against isolated migrations without binding a port.
const dir = mkdtempSync(join(tmpdir(), 'pgv-rotation-'));
const app = Fastify();
let db: typeof import('../src/db.js').db;
let actor = 'leaver';
const proof = randomBytes(32).toString('base64');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dir);
  vi.stubEnv('LIVEKIT_SECRET', randomBytes(32).toString('hex'));
  ({ db } = await import('../src/db.js'));
  app.addHook('onRequest', async (request) => {
    request.user = { id: actor, nick: actor };
  });
  await app.register((await import('../src/routes/users.js')).userRoutes);
  await app.register((await import('../src/routes/bootstrap.js')).bootstrapRoutes);
  await app.register((await import('../src/routes/reactions.js')).reactionRoutes);
  for (const id of ['leaver', 'owner']) {
    db.prepare(`INSERT INTO users(id,nick,kdf_salt,verifier,public_key,key_blob,created_at)
                VALUES (?,?,?,?,?,?,1)`).run(
      id, id, randomBytes(16).toString('hex'), await argon2.hash(id === 'leaver' ? proof : randomBytes(32)),
      randomBytes(32).toString('base64'), randomBytes(80).toString('base64'),
    );
  }
  db.exec(`
    INSERT INTO communities(id,name,owner_id,created_at) VALUES ('joined','joined','owner',1),('other','other','owner',2);
    INSERT INTO members VALUES ('joined','leaver','member',1),('joined','owner','owner',1),('other','owner','owner',1);
    INSERT INTO channels(id,community_id,name,type,created_at) VALUES
      ('one','joined','one','text',1),('two','joined','two','text',2),('three','other','three','text',1);
    INSERT INTO messages(channel_id,sender_id,key_version,sent_at) VALUES ('one','owner',1,1),('one','leaver',1,2);
    INSERT INTO attachments VALUES ('keep','ch','one',1,'owner',1,1,X'01'),('purge','ch','one',2,'leaver',1,1,X'02');
    INSERT INTO gdm_channels VALUES ('group','group','owner',7,1),('unrelated','unrelated','owner',2,1);
    INSERT INTO gdm_members VALUES ('group','owner',1),('group','leaver',2),('unrelated','owner',1);
    INSERT INTO gdm_messages(channel_id,sender_id,key_version,sent_at) VALUES ('group','owner',7,1);
    INSERT INTO dm_channels VALUES ('pair','leaver','owner',1,1);
    INSERT INTO dm_messages(channel_id,sender_id,key_version,sent_at) VALUES ('pair','owner',1,1);
  `);
});

beforeEach(() => {
  actor = 'leaver';
  db.exec('SAVEPOINT fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO fixture; RELEASE fixture');
});

afterAll(async () => {
  await app.close();
  db?.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('keeps identical message IDs independent across scopes and enforces a DM block at the limit', async () => {
  for (const scope of ['channels/one', 'gdms/group', 'dms/pair']) {
    const url = `/${scope}/messages/1/reactions`;
    const add = (emoji: string) => app.inject({ method: 'POST', url, payload: { emoji } });
    for (const emoji of ['👍', '😀', '🔥', '🎉', '👏', '👍']) expect((await add(emoji)).statusCode).toBe(204);
    const sixth = await add('🚀');
    expect(sixth.statusCode).toBe(400);
    expect(sixth.json()).toEqual({ error: 'mesajda emoji sınırı' });
    expect((await app.inject({ method: 'DELETE', url, query: { emoji: '👍' } })).statusCode).toBe(204);
    expect((await add('🚀')).statusCode).toBe(204);
  }
  db.exec("INSERT INTO user_blocks VALUES ('owner','leaver',1)");
  const url = '/dms/pair/messages/1/reactions';
  expect((await app.inject({ method: 'POST', url, payload: { emoji: '👍' } })).statusCode).toBe(403);
  expect((await app.inject({ method: 'DELETE', url, query: { emoji: '🚀' } })).statusCode).toBe(403);
});

it('rolls back failed deletion and commits rotation and attachment cleanup only for affected memberships', async () => {
  const remove = () => app.inject({ method: 'DELETE', url: '/users/me', payload: { auth_material: proof } });
  db.exec(`CREATE TEMP TRIGGER abort_delete BEFORE DELETE ON users
           BEGIN SELECT RAISE(ABORT, 'forced rollback'); END`);
  const failed = await remove();
  expect(failed.statusCode).toBe(500);
  expect(failed.json().message).toContain('forced rollback');
  expect(db.prepare('SELECT * FROM gdm_rotation_pending').all()).toEqual([]);
  expect(db.prepare('SELECT id FROM channels WHERE needs_rekey').all()).toEqual([]);
  expect(db.prepare('SELECT id FROM attachments').all()).toHaveLength(2);
  db.exec('DROP TRIGGER abort_delete');
  expect((await remove()).statusCode).toBe(200);
  expect(db.prepare('SELECT id FROM attachments').all()).toEqual([{ id: 'keep' }]);
  expect(db.prepare('SELECT * FROM gdm_rotation_pending').all()).toEqual([
    { channel_id: 'group', key_version: 7, departed_user_id: 'leaver' },
  ]);
  actor = 'owner';
  const boot = await app.inject({ method: 'GET', url: '/bootstrap' });
  expect(boot.statusCode).toBe(200);
  expect(boot.json().communities).toMatchObject([
    { id: 'joined', channels: [{ id: 'one', needs_rekey: true }, { id: 'two', needs_rekey: true }] },
    { id: 'other', channels: [{ id: 'three', needs_rekey: false }] },
  ]);
  expect(boot.json().gdms).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'group', rotation_pending: true }),
    expect.objectContaining({ id: 'unrelated', rotation_pending: false }),
  ]));
});
