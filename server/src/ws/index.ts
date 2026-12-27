import { WebSocketServer, type WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import { sha256, verifySession } from '../auth/sessions.js';
import { hub } from './hub.js';
import { db } from '../db.js';
import { getDm } from '../lib/social.js';
import { getChannel, memberRole } from '../lib/access.js';

// Auth-first-frame protocol: the first message must authenticate the socket,
// anything else closes it. After that voice_state, call signaling and typing
// relays are accepted.
export function attachWs(app: FastifyInstance): void {
  const wss = new WebSocketServer({ server: app.server, path: '/ws', maxPayload: 1 << 20 });

  wss.on('connection', (ws: WebSocket, req) => {
    let authed = false;
    let userId = '';

    // cookie fallback: browsers carry the httpOnly session cookie on the
    // upgrade request, so the auth frame needs no token at all
    const cookieToken = /(?:^|;\s*)pgv_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];

    // auth gelmeden bekleyen soket sonsuza kadar açık kalamaz — açılıp
    // bırakılan bağlantı havuzunu doldurur; kısa süre sonra kes
    const authTimer = setTimeout(() => {
      if (!authed) ws.close(4004, 'auth zaman aşımı');
    }, 10_000);

    ws.on('message', (raw) => {
      let msg: {
        type?: string;
        token?: string;
        channel_id?: string;
        state?: string;
        deafened?: boolean;
        payload?: string;
        id?: number;
        hash?: string;
        communities?: unknown;
        in?: boolean;
        streamer?: string;
        on?: boolean;
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        ws.close(4002, 'geçersiz json');
        return;
      }
      if (!authed) {
        if (msg?.type !== 'auth') {
          ws.close(4001, 'önce auth');
          return;
        }
        const token = typeof msg.token === 'string' ? msg.token : cookieToken;
        const user = token ? verifySession(token) : null;
        if (!user) {
          ws.close(4003, 'geçersiz oturum');
          return;
        }
        authed = true;
        userId = user.id;
        clearTimeout(authTimer);
        hub.register(ws, user, sha256(token!));
        ws.send(JSON.stringify({ type: 'ready' }));
        return;
      }
      if (
        msg?.type === 'voice_state' &&
        typeof msg.channel_id === 'string' &&
        (msg.state === 'joined' || msg.state === 'left')
      ) {
        const channel = getChannel(msg.channel_id);
        if (channel?.type !== 'voice' || !memberRole(channel.community_id, userId)) return;
        // Leaving must still work while the room is frozen for key rotation.
        if (msg.state === 'joined' && (channel.needs_rekey || !db.prepare(
          'SELECT 1 FROM wrapped_channel_keys WHERE channel_id = ? AND user_id = ? AND key_version = ?',
        ).get(channel.id, userId, channel.key_version))) return;
        const nick = db.prepare('SELECT nick FROM users WHERE id = ?').get(userId) as
          | { nick: string }
          | undefined;
        if (!nick) return;
        hub.setVoice(userId, nick.nick, channel.community_id, msg.channel_id, msg.state === 'joined', msg.deafened === true);
        return;
      }

      // --- yayın izleyici sinyali (stream_watch — voice_state deseninin
      // aynası): istemci bir yayını izlemeye başlayınca/bırakınca yollar;
      // sunucu göndereni kanalın ses presence'ında doğrular, kitle yalnız
      // aynı kanalın ses üyeleri. Zero-knowledge: yalnız metadata taşınır.
      if (
        msg?.type === 'stream_watch' &&
        typeof msg.channel_id === 'string' &&
        typeof msg.streamer === 'string' &&
        msg.streamer.length > 0 &&
        msg.streamer.length <= 128 &&
        typeof msg.on === 'boolean'
      ) {
        const channel = getChannel(msg.channel_id);
        if (channel) {
          if (channel.type !== 'voice' || channel.needs_rekey || !memberRole(channel.community_id, userId)) return;
        } else if (!getDm(msg.channel_id, userId)) return;
        hub.setStreamWatch(userId, msg.channel_id, msg.streamer, msg.on);
        return;
      }

      // --- typing indicators: pure relay, no state, no history ---
      // community channels reach every member of the community (every member
      // holds every channel key anyway — channel membership is not a secret);
      // dm/gdm reach only the other participants
      if (msg?.type === 'typing' && typeof msg.channel_id === 'string') {
        const community = db
          .prepare('SELECT community_id FROM channels WHERE id = ?')
          .get(msg.channel_id) as { community_id: string } | undefined;
        const typer = db.prepare('SELECT nick FROM users WHERE id = ?').get(userId) as
          | { nick: string }
          | undefined;
        if (!typer) return;
        const payload = {
          type: 'channel:typing',
          channel_id: msg.channel_id,
          user: { id: userId, nick: typer.nick },
        };
        if (community) {
          if (!memberRole(community.community_id, userId)) return;
          hub.broadcast(community.community_id, payload);
          return;
        }
        if (msg.channel_id.startsWith('dm_')) {
          const dm = getDm(msg.channel_id, userId);
          if (dm) hub.sendToUser(dm.user_a === userId ? dm.user_b : dm.user_a, payload);
          return;
        }
        if (msg.channel_id.startsWith('gdm_')) {
          const members = db
            .prepare('SELECT user_id FROM gdm_members WHERE channel_id = ?')
            .all(msg.channel_id) as { user_id: string }[];
          for (const m of members) {
            if (m.user_id !== userId) hub.sendToUser(m.user_id, payload);
          }
        }
      }

      // --- DH self-update duyurusu (Faz 5c): opak relay — payload (b64
      // kanon+imza) sunucu için anlamsızdır: saklanmaz, yorumlanmaz, yalnız
      // kanal kitlesine iletilir; kriptografik doğrulama alıcıdadır
      // (spec: docs/faz5-dh-ratchet-design.md §6). Sunucu plaintext görmez.
      if (msg?.type === 'dh_update' && typeof msg.channel_id === 'string' && typeof msg.payload === 'string') {
        // sığ sınır: kanon (~≤160B) + imza 64B, b64 — fazlası iletilmeden düşer
        if (msg.payload.length > 512 || !/^[A-Za-z0-9+/]+={0,2}$/.test(msg.payload)) return;
        const ch = db
          .prepare('SELECT community_id FROM channels WHERE id = ?')
          .get(msg.channel_id) as { community_id: string } | undefined;
        const payload = {
          type: 'dh_update',
          channel_id: msg.channel_id,
          payload: msg.payload,
          from: userId,
        };
        if (ch) {
          if (!memberRole(ch.community_id, userId)) return;
          hub.broadcast(ch.community_id, payload);
          return;
        }
        if (msg.channel_id.startsWith('dm_')) {
          const dm = getDm(msg.channel_id, userId);
          if (dm) hub.sendToUser(dm.user_a === userId ? dm.user_b : dm.user_a, payload);
          return;
        }
        if (msg.channel_id.startsWith('gdm_')) {
          const members = db
            .prepare('SELECT user_id FROM gdm_members WHERE channel_id = ?')
            .all(msg.channel_id) as { user_id: string }[];
          for (const m of members) {
            if (m.user_id !== userId) hub.sendToUser(m.user_id, payload);
          }
        }
      }

      // --- Keylog head gossip (Faz 6): her istemci kendi doğrulanmış
      // head'ini üyesi olduğu topluluklara periyodik yayınlar. Sunucu
      // yalnız relay: saklamaz, yorumlamaz; üyelik kontrolü ile kitleye
      // iletir. Çatışma çözümü alıcıdadır (spec: docs/faz6-keygossip-design.md).
      // Sunucu plaintext görmez invariant'ı korunur — id/hash public alanlar.
      if (msg?.type === 'keylog_head' && Array.isArray(msg.communities)) {
        // sığ sınır: id pozitif 32-bit tam sayı, hash 64 hex, communities string[] (≤64)
        if (
          typeof msg.id !== 'number' ||
          !Number.isInteger(msg.id) ||
          msg.id < 1 ||
          msg.id > 0x7fffffff ||
          typeof msg.hash !== 'string' ||
          !/^[0-9a-f]{64}$/.test(msg.hash) ||
          msg.communities.length > 64 ||
          !msg.communities.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 64)
        ) {
          return;
        }
        const sender = db.prepare('SELECT nick FROM users WHERE id = ?').get(userId) as
          | { nick: string }
          | undefined;
        if (!sender) return;
        for (const communityId of msg.communities as string[]) {
          if (!memberRole(communityId, userId)) continue; // üye değilse bu scope atlanır
          // EM-DEBUG: temporary keylog publisher trace, revert after diagnosis.
          console.log('[EM-DEBUG] keylog_head', JSON.stringify({ nick: sender.nick, id: msg.id, hash: msg.hash.slice(0, 8), ts: Date.now() }));
          const localEntry = db.prepare('SELECT entry_hash FROM key_log WHERE id = ?').get(msg.id) as
            | { entry_hash: string }
            | undefined;
          const localMax = db.prepare('SELECT MAX(id) AS id FROM key_log').get() as
            | { id: number | null }
            | undefined;
          // EM-DEBUG: compare relayed head against this server's local chain.
          console.log('[EM-DEBUG] keylog_head vs local', JSON.stringify({ nick: sender.nick, id: msg.id, remote: msg.hash.slice(0, 8), local: localEntry?.entry_hash?.slice(0, 8) ?? null, localMaxId: localMax?.id ?? null }));
          hub.broadcast(communityId, {
            type: 'keylog_head',
            community_id: communityId,
            id: msg.id,
            hash: msg.hash,
            from: userId,
          });
        }
        return;
      }

      // --- DM arama presence (Discord green-ring): odadaki taraf duyurur ---
      if (
        msg?.type === 'dm:voice' &&
        typeof msg.channel_id === 'string' &&
        typeof msg.in === 'boolean'
      ) {
        const dm = getDm(msg.channel_id, userId);
        if (dm) {
          const peerId = dm.user_a === userId ? dm.user_b : dm.user_a;
          hub.setDmVoice(userId, msg.channel_id, peerId, msg.in);
        }
        return;
      }

      // --- 1:1 DM call signaling (caller/relayed; media goes through LiveKit) ---
      const CALL_MSGS = ['call:ring', 'call:accept', 'call:decline', 'call:cancel'] as const;
      if (
        typeof msg?.type === 'string' &&
        (CALL_MSGS as readonly string[]).includes(msg.type) &&
        typeof msg.channel_id === 'string'
      ) {
        const dm = getDm(msg.channel_id, userId);
        if (!dm) return;
        const peerId = dm.user_a === userId ? dm.user_b : dm.user_a;
        const nick = db.prepare('SELECT nick FROM users WHERE id = ?').get(userId) as
          | { nick: string }
          | undefined;
        const nickStr = nick?.nick ?? '?';
        switch (msg.type) {
          case 'call:ring':
            // caller is signaling — track the call so we can end it on disconnect
            hub.addDmCall(msg.channel_id, userId, peerId);
            hub.sendToUser(peerId, {
              type: 'call:incoming',
              channel_id: msg.channel_id,
              from: { id: userId, nick: nickStr },
            });
            break;
          case 'call:accept':
            hub.addDmCall(msg.channel_id, userId, peerId);
            hub.sendToUser(peerId, { type: 'call:accepted', channel_id: msg.channel_id });
            break;
          case 'call:decline':
            hub.endDmCallFor(userId, 'declined');
            hub.sendToUser(peerId, { type: 'call:declined', channel_id: msg.channel_id });
            break;
          case 'call:cancel':
            hub.endDmCallFor(userId, 'cancelled');
            hub.sendToUser(peerId, { type: 'call:cancelled', channel_id: msg.channel_id });
            break;
        }
      }
    });

    ws.on('pong', () => hub.markAlive(ws));
    ws.on('close', () => {
      clearTimeout(authTimer);
      if (authed) hub.unregister(ws);
    });
  });

  const sweep = setInterval(() => hub.sweep(), 30_000);
  wss.on('close', () => clearInterval(sweep));
}
