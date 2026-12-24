import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { hub } from '../ws/hub.js';
import { livekitStats } from '../livekit.js';

const n = (sql: string, ...args: unknown[]): number =>
  (db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;

/** Instance-wide counters are opt-in. A community role grants no instance privileges. */
export async function statsRoutes(app: FastifyInstance): Promise<void> {
  const operator = process.env.STATS_USER_ID?.trim();
  app.get('/stats', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (!operator || req.user.id !== operator) return reply.code(404).send({ error: 'bulunamadı' });
    // SFU erişilemezse stats düşmesin — 0'la devam
    let sfu = { rooms: 0, participants: 0 };
    try {
      sfu = await livekitStats();
    } catch {
      // LiveKit down / restarting
    }
    return {
      users: n('SELECT COUNT(*) AS n FROM users'),
      sessions24h: n('SELECT COUNT(*) AS n FROM sessions WHERE created_at > ?', Date.now() - 86_400_000),
      openSockets: hub.openSockets(),
      voicePeers: hub.voicePeers(),
      dmCalls: hub.dmCallCount(),
      sfuRooms: sfu.rooms,
      sfuParticipants: sfu.participants,
    };
  });
}
