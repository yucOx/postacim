import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { revokeDeviceSessions, sha256 } from '../auth/sessions.js';
import { hub } from '../ws/hub.js';

const sessionId = (deviceId: string | null, createdAt: number): string => `${deviceId ?? 'primary'}:${createdAt}`;

export async function sessionRoutes(app: FastifyInstance): Promise<void> {
  app.get('/sessions/active', async (req) => {
    const current = db.prepare('SELECT created_at FROM sessions WHERE token_hash = ?').get(sha256(req.sessionToken)) as { created_at: number } | undefined;
    const rows = db.prepare(`SELECT s.created_at, s.expires_at, s.device_id, s.revoked_at, d.name AS device_name, d.revoked_at AS device_revoked_at
      FROM sessions s LEFT JOIN users_devices d ON d.id = s.device_id
      WHERE s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at >= ? ORDER BY s.created_at DESC`).all(req.user.id, Date.now()) as { created_at: number; expires_at: number; device_id: string | null; device_name?: string; revoked_at: number | null; device_revoked_at: number | null }[];
    return { sessions: rows.filter((r) => r.device_revoked_at == null).map((r) => ({
      id: sessionId(r.device_id, r.created_at),
      device_id: r.device_id,
      label: r.device_name || (r.device_id ? r.device_id.slice(0, 8) : 'primary'),
      created_at: r.created_at,
      last_active: r.created_at,
      current: current?.created_at === r.created_at,
    })) };
  });

  app.delete('/sessions/:id', async (req, reply) => {
    const id = decodeURIComponent((req.params as { id: string }).id);
    const split = id.lastIndexOf(':');
    const deviceId = split > 0 && id.slice(0, split) !== 'primary' ? id.slice(0, split) : null;
    const createdAt = Number(id.slice(split + 1));
    if (!Number.isInteger(createdAt)) return reply.code(400).send({ error: 'invalid session' });
    const row = db.prepare('SELECT token_hash, device_id FROM sessions WHERE user_id = ? AND created_at = ? AND revoked_at IS NULL').get(req.user.id, createdAt) as { token_hash: string; device_id: string | null } | undefined;
    if (!row || row.device_id !== deviceId) return reply.code(404).send({ error: 'session not found' });
    if (deviceId) {
      revokeDeviceSessions(req.user.id, deviceId);
      hub.closeUserDevice(req.user.id, deviceId, 'session revoked');
    } else {
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND created_at = ?').run(Date.now(), req.user.id, createdAt);
      hub.closeUserSession(req.user.id, row.token_hash, 'session revoked');
    }
    return reply.code(204).send();
  });
}
