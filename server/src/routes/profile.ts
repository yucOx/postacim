import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';

interface Profile {
  banner: string;
  bio: string;
  status: string;
  activity: string;
}

export async function profileRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>('/users/:id/profile', async (req, reply) => {
    const { id } = req.params;
    const viewer = req.user.id;
    reply.header('Cache-Control', 'private, no-store');
    if (id !== viewer) {
      const pair = { viewer, id };
      const blocked = db.prepare(`SELECT 1 FROM user_blocks
        WHERE (user_id=@viewer AND blocked_id=@id) OR (user_id=@id AND blocked_id=@viewer)`).get(pair);
      const allowed = !blocked && db.prepare(`SELECT 1 FROM friends
        WHERE (user_a=@viewer AND user_b=@id) OR (user_b=@viewer AND user_a=@id)
        UNION ALL SELECT 1 FROM members a JOIN members b ON a.community_id=b.community_id
        WHERE a.user_id=@viewer AND b.user_id=@id LIMIT 1`).get(pair);
      if (!allowed) return reply.code(204).send();
    }
    const row = db.prepare('SELECT banner, bio, status, activity FROM profiles WHERE user_id = ?').get(id);
    return row ?? { banner: 'amber', bio: '', status: '', activity: '' };
  });

  app.patch<{ Body: Profile }>('/users/me/profile', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['banner', 'bio', 'status', 'activity'],
      properties: {
        banner: { type: 'string', enum: ['amber', 'ocean', 'violet', 'forest'] },
        bio: { type: 'string', maxLength: 180 },
        status: { type: 'string', maxLength: 60 },
        activity: { type: 'string', maxLength: 60 },
      },
    } },
  }, async (req, reply) => {
    const { banner, bio, status, activity } = req.body;
    db.prepare(`INSERT INTO profiles(user_id,banner,bio,status,activity) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET banner=excluded.banner, bio=excluded.bio,
      status=excluded.status, activity=excluded.activity`)
      .run(req.user.id, banner, bio.trim(), status.trim(), activity.trim());
    return reply.code(204).send();
  });
}
