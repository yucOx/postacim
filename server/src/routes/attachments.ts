import type { FastifyInstance } from 'fastify';
import { getChannel, memberRole } from '../lib/access.js';
import { getAttachment } from '../lib/attachments.js';
import { getDm } from '../lib/social.js';
import { getGdm } from './gdms.js';

// Şifreli ek baytı — üyelik denetimi mesaj route'larındakiyle aynı: satırın
// scope+channel_id'inden kanal bulunur, ch'de topluluk üyeliği, dm/gdm'de
// taraf/üye olunması istenir. Yanıt ham şifreli bayttır (octet-stream);
// anahtar mesaj gövdesinin içinde, yalnız üyelerin cihazında çözülür.
// `data` içeriğine burada da bakılmaz, log da edilmez (logger url'yi
// query'siz kırpar; gövde hiç serileştirilmez).
export async function attachmentRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/:scope/attachments/:id',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const { scope, id } = req.params as { scope: string; id: string };
      if (scope !== 'ch' && scope !== 'dm' && scope !== 'gdm') {
        return reply.code(404).send({ error: 'ek bulunamadı' });
      }
      const row = getAttachment(id);
      if (!row || row.scope !== scope) {
        return reply.code(404).send({ error: 'ek bulunamadı' });
      }
      if (scope === 'ch') {
        const ch = getChannel(row.channel_id);
        if (!ch) return reply.code(404).send({ error: 'kanal bulunamadı' });
        if (!memberRole(ch.community_id, req.user.id)) {
          return reply.code(403).send({ error: 'üye değilsin' });
        }
      } else if (scope === 'dm') {
        if (!getDm(row.channel_id, req.user.id)) {
          return reply.code(404).send({ error: 'DM bulunamadı' });
        }
      } else {
        if (!getGdm(row.channel_id, req.user.id)) {
          return reply.code(404).send({ error: 'grup bulunamadı' });
        }
      }
      // şifreli zarf — tarayıcıya MIME ipucu vermemek için octet-stream
      reply.header('content-type', 'application/octet-stream');
      return reply.send(row.data);
    },
  );
}
