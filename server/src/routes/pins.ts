import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { getChannel, isStaff, memberRole } from '../lib/access.js';
import { getDm, isBlocked } from '../lib/social.js';
import { getGdm, gdmMemberIds } from './gdms.js';
import { hub } from '../ws/hub.js';

function access(scope: string, id: string, uid: string) {
  if (scope === 'ch') {
    const ch = getChannel(id);
    const role = ch && memberRole(ch.community_id, uid);
    if (!role || !ch) return;
    return { canPin: isStaff(role), emit: (e: unknown) => hub.broadcast(ch.community_id, e) };
  }
  if (scope === 'dm') {
    const dm = getDm(id, uid);
    if (!dm) return;
    return { canPin: !isBlocked(dm.user_a, dm.user_b), emit: (e: unknown) => hub.sendToUsers([dm.user_a, dm.user_b], e) };
  }
  const group = getGdm(id, uid);
  if (!group) return;
  return { canPin: group.creator_id === uid, emit: (e: unknown) => hub.sendToUsers(gdmMemberIds(id), e) };
}

export async function pinRoutes(app: FastifyInstance) {
  for (const [scope, table] of Object.entries({ ch: 'messages', dm: 'dm_messages', gdm: 'gdm_messages' })) {
    const path = `/pins/${scope}/:id`;
    const live = 'channel_id = ? AND deleted = 0 AND (expires_at IS NULL OR expires_at > ?)';
    const list = db.prepare(`SELECT id FROM ${table} WHERE ${live} AND pinned_at IS NOT NULL ORDER BY pinned_at DESC, id DESC`);
    const update = db.prepare(`UPDATE ${table} SET pinned_at = ? WHERE ${live} AND id = ?`);
    app.get<{ Params: { id: string } }>(path, async (req, reply) => {
      const { id } = req.params;
      const ctx = access(scope, id, req.user.id);
      if (!ctx) return reply.code(404).send();
      return { ids: (list.all(id, Date.now()) as { id: number }[]).map(row => row.id), canPin: ctx.canPin };
    });
    app.patch<{ Params: { id: string; mid: string }; Body: { pinned: boolean } }>(
      path + '/:mid', {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: { body: { type: 'object', required: ['pinned'], properties: { pinned: { type: 'boolean' } } } },
      }, async (req, reply) => {
        const { id, mid } = req.params;
        const ctx = access(scope, id, req.user.id);
        if (!ctx) return reply.code(404).send();
        if (!ctx.canPin) return reply.code(403).send();
        const message = Number(mid);
        const now = Date.now();
        const active = list.all(id, now) as { id: number }[];
        if (!Number.isSafeInteger(message) || message < 1) return reply.code(400).send();
        if (req.body.pinned && active.length >= 50 && !active.some(row => row.id === message)) {
          return reply.code(409).send();
        }
        if (!update.run(req.body.pinned ? now : null, id, now, message).changes) return reply.code(404).send();
        ctx.emit({ type: 'pin:update', channel_id: id, message_id: message, pinned: req.body.pinned });
        return reply.code(204).send();
      },
    );
  }
}
