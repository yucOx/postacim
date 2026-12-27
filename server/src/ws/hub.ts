import type { WebSocket } from 'ws';
import { db } from '../db.js';

export interface HubClient {
  userId: string;
  nick: string;
  deviceId: string | null;
  tokenHash: string;
  communities: Set<string>;
  alive: boolean;
}

// community -> channel -> userId -> nick; in-memory, rebuilt from live sockets.
// LiveKit stays the source of truth for actual call state; this drives sidebar UI.
type VoiceMember = { nick: string; deafened: boolean };
type VoiceMap = Map<string, Map<string, Map<string, VoiceMember>>>;

// channel -> yayıncı identity -> izleyici user_id kümesi — stream_watch sayaç
// durumu (Go Live izleyici rozeti). Ses presence haritasının gölgesi: oda
// boşalınca/düşen izleyiciyle birlikte temizlenir. Sunucu metadata taşır.
type StreamWatchMap = Map<string, Map<string, Set<string>>>;

interface DmCallRow {
  channelId: string;
  userA: string;
  userB: string;
}

// === 2 vCPU/3 GB optimizasyonu (docs/NETWORKING.md) ===
// 50 kişilik odada birisi mesaj yazınca 49 send() syscall = context
// switch. 16 ms tick penceresinde topla → 1 send (frame + merge) ≈ %30
// daha az CPU. Tradeoff: oyuncu hissi hassas olan oyun oynamıyoruz,
// 16 ms fark edilmez; mesaj 1-2 frame kayıyor (Discord/Slack benzeri).
const BROADCAST_TICK_MS = 16;
const PRESENCE_BUCKET_MS = 60_000;

// Mobil tarayıcılar arka plana geçince presence WS'ini kapatır (OS radyo
// yönetimi / iOS ~30 sn) — ama LiveKit medya hattı (WebRTC + istemci
// keepalive) canlı kalabilir: ses odada akar, sidebar'da kullanıcı yok
// görünürdu. Discord gibi: WS düşünce kullanıcı anında düşürülmez; grace
// içinde geri bağlanırsa presence hiç sarsılmaz, gelmezse gerçek ayrılma
// (presence temizliği + DM aramasına call:ended) işlenir.
const VOICE_GRACE_MS = 120_000;

class Hub {
  private clients = new Map<WebSocket, HubClient>();
  private voice: VoiceMap = new Map();
  // yayın izleyici durumları (stream_watch) — kanal ses presence'ına bağlı
  private streamWatch: StreamWatchMap = new Map();
  // active 1:1 DM calls keyed by dm channel id; mirrors voice above but for DMs.
  // needed so a peer dropping their socket cleanly notifies the other side.
  private dmCalls = new Map<string, DmCallRow>();
  // DM call PRESENCE (Discord green-ring): LiveKit odasına bağlı kullanıcı
  // kendini duyurur; peer "X aramada — katıl" göstergesi için. dmCalls'tan
  // farkı: bir taraf cancel etse de odada kalan duyuruyu sürdürür.
  private dmVoice = new Map<string, { channelId: string; peerId: string }>(); // userId ->
  // outgoing frame queues: ws → frames pending this tick. Set keeps insertion
  // order and drops true duplicates (same payload twice) WITHOUT losing
  // distinct events — a Map<ws, string> would let the last event overwrite
  // earlier ones sent in the same 16 ms window (message loss, caught by
  // reactions.test.ts: rapid add→remove delivered only "remove").
  private outboundFrames = new Map<WebSocket, Set<string>>();
  private batcher: NodeJS.Timeout | null = null;
  // userId -> pending leave grace timer (socket closed, waiting for reconnect)
  private leaveGraces = new Map<string, NodeJS.Timeout>();
  // Presence transitions are coalesced per user. First transition is immediate
  // for existing UX; later transitions wait for the 60s privacy bucket.
  private presenceLastBroadcast = new Map<string, number>();
  private pendingPresence = new Map<string, boolean>();
  private presenceTimers = new Map<string, NodeJS.Timeout>();
  // görünmez mod (Discord invisible): herkeste çevrimdışı görünür; bu
  // kullanıcı için online/offline duyurusu ve snapshot'a eklenme yapılmaz.
  // Kullanıcının karşısındakilerin presence'ını görmesi etkilenmez.
  // Boot'ta DB'den doldurulur — restart sonrası tercih kaybolmasın.
  private hidden = new Set(
    (db.prepare('SELECT id FROM users WHERE presence_hidden = 1').all() as { id: string }[]).map(
      (r) => r.id,
    ),
  );

  register(ws: WebSocket, user: { id: string; nick: string; device_id?: string | null }, tokenHash: string): void {
    // grace içinde geri döndüyse presence hiç düşmedi — "online" duyurusu
    // gerekmez (tekrar yayın peers'ta fark yaratmaz ama gereksiz)
    const returning = this.leaveGraces.has(user.id);
    const alreadyOnline = !returning && this.hasSocket(user.id);
    const communities = new Set(
      (
        db.prepare('SELECT community_id FROM members WHERE user_id = ?').all(user.id) as {
          community_id: string;
        }[]
      ).map((r) => r.community_id),
    );
    this.clients.set(ws, { userId: user.id, nick: user.nick, deviceId: user.device_id ?? null, tokenHash, communities, alive: true });
    // the user reconnected inside the grace window — presence never dropped,
    // cancel the pending real-leave
    const grace = this.leaveGraces.get(user.id);
    if (grace) {
      clearTimeout(grace);
      this.leaveGraces.delete(user.id);
    }
    // F5 / yeni oturum: peers'ın şu anki DM arama presence'ını gönder ki
    // "X aramada" göstergesi kaybolmasın
    this.sendDmVoiceSnapshotTo(user.id);
    // ses odası snapshot'ı: üyesi olduğum toplulukların ses odalarında kimler
    // var — yoksa F5 sonrası odalar boş görünüyordu, kendi katılımına kadar
    this.sendVoiceSnapshotTo(user.id);
    // aktiflik anlık görüntüsü: arkadaşlarım + topluluk üyelerinden kimler bağlı
    this.presenceSnapshot(user.id);
    // görünmez kullanıcı için online duyurusu YAPILMAZ — herkeste çevrimdışı
    if (!returning && !alreadyOnline && !this.hidden.has(user.id)) this.broadcastPresence(user.id, true);
  }

  unregister(ws: WebSocket): void {
    const client = this.clients.get(ws);
    this.clients.delete(ws);
    if (!client) return;
    // the user still has another open socket (multi-tab) — nothing to do
    for (const c of this.clients.values()) {
      if (c.userId === client.userId) return;
    }
    if (this.leaveGraces.has(client.userId)) return; // already waiting
    const userId = client.userId;
    const t = setTimeout(() => {
      this.leaveGraces.delete(userId);
      // grace expired — bail if a new socket appeared meanwhile
      for (const c of this.clients.values()) {
        if (c.userId === userId) return;
      }
      // drop the user's voice presence entries; each affected channel broadcasts
      this.dropVoiceFor(userId);
      // a DM-call peer never came back — end the call for the other side too
      this.endDmCallFor(userId, 'peer_disconnected');
      // DM presence de bitti — peer'daki "X aramada" göstergesi insin
      this.dropDmVoiceFor(userId);
      // aktiflik: gerçek ayrılma — yeşil nokta insin (görünmezse zaten
      // düşük görünüyordur, boşuna duyuru yapma)
      if (!this.hidden.has(userId)) this.broadcastPresence(userId, false);
    }, VOICE_GRACE_MS);
    // never keep the process alive just for a grace timer (tests, shutdown)
    t.unref?.();
    this.leaveGraces.set(userId, t);
  }

  private dropVoiceFor(userId: string, scope?: string): void {
    for (const [communityId, byChannel] of this.voice) {
      if (scope && communityId !== scope) continue;
      for (const [channelId, users] of byChannel) {
        if (users.delete(userId)) {
          this.dropStreamWatchers(userId, channelId);
          this.broadcastVoice(communityId, channelId);
          if (!users.size) byChannel.delete(channelId);
        }
      }
      if (!byChannel.size) this.voice.delete(communityId);
    }
  }

  forgetVoiceChannel(communityId: string, channelId: string): void {
    const channels = this.voice.get(communityId);
    channels?.delete(channelId);
    if (!channels?.size) this.voice.delete(communityId);
    this.streamWatch.delete(channelId);
  }

  freezeVoiceChannel(communityId: string, channelId: string): void {
    this.broadcast(communityId, { type: 'voice:frozen', community_id: communityId, channel_id: channelId });
    this.forgetVoiceChannel(communityId, channelId);
  }

  markAlive(ws: WebSocket): void {
    const c = this.clients.get(ws);
    if (c) c.alive = true;
  }

  sweep(): WebSocket[] {
    const dead: WebSocket[] = [];
    for (const [ws, c] of this.clients) {
      const session = db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at >= ?').get(c.tokenHash, Date.now());
      if (!session) {
        ws.close(4003, 'session revoked');
        this.unregister(ws);
        dead.push(ws);
        continue;
      }
      if (!c.alive) dead.push(ws);
      else {
        c.alive = false;
        ws.ping();
      }
    }
    for (const ws of dead) ws.terminate();
    return dead;
  }

  joinCommunity(userId: string, communityId: string): void {
    for (const c of this.clients.values()) {
      if (c.userId === userId) c.communities.add(communityId);
    }
  }

  leaveCommunity(userId: string, communityId: string): void {
    for (const c of this.clients.values()) {
      if (c.userId === userId) c.communities.delete(communityId);
    }
    // Revocation cannot wait for the user's last socket to disconnect.
    this.dropVoiceFor(userId, communityId);
  }

  broadcast(communityId: string, payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const [ws, c] of this.clients) {
      if (c.communities.has(communityId) && ws.readyState === ws.OPEN) this.enqueue(ws, data);
    }
  }

  /** to every socket of one user regardless of room membership */
  sendToUser(userId: string, payload: unknown): void {
    this.sendToUsers([userId], payload);
  }

  sendToUsers(userIds: string[], payload: unknown): void {
    const set = new Set(userIds);
    const data = JSON.stringify(payload);
    for (const [ws, c] of this.clients) {
      if (set.has(c.userId) && ws.readyState === ws.OPEN) this.enqueue(ws, data);
    }
  }

  sendToOtherSessions(userId: string, tokenHash: string, payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const [ws, c] of this.clients) {
      if (c.userId === userId && c.tokenHash !== tokenHash && ws.readyState === ws.OPEN) this.enqueue(ws, data);
    }
  }

  closeUserDevice(userId: string, deviceId: string, reason: string): void {
    for (const [ws, client] of this.clients) {
      if (client.userId === userId && client.deviceId === deviceId) ws.close(4003, reason);
    }
  }

  closeUserSession(userId: string, tokenHash: string, reason: string): void {
    for (const [ws, client] of this.clients) {
      if (client.userId === userId && client.tokenHash === tokenHash) ws.close(4003, reason);
    }
  }

  closeUserSessions(userId: string, reason: string): void {
    for (const [ws, client] of this.clients) {
      if (client.userId === userId) ws.close(4003, reason);
    }
  }

  /** Dedup + batch: identical frame strings on the same socket collapse; every
   *  distinct frame is kept in order and flushed on the BROADCAST_TICK_MS tick.
   *  First enqueue schedules the timer; later ones just queue (trailing flush
   *  ~16 ms after first activity). */
  private enqueue(ws: WebSocket, data: string): void {
    let frames = this.outboundFrames.get(ws);
    if (!frames) {
      frames = new Set();
      this.outboundFrames.set(ws, frames);
    }
    frames.add(data);
    if (this.batcher) return;
    this.batcher = setTimeout(() => this.flush(), BROADCAST_TICK_MS);
  }

  private flush(): void {
    this.batcher = null;
    for (const [ws, frames] of this.outboundFrames) {
      if (ws.readyState === ws.OPEN) {
        for (const data of frames) ws.send(data);
      }
    }
    this.outboundFrames.clear();
  }

  /** mark a DM call as active between two users. notify the other side when one drops. */
  addDmCall(channelId: string, userA: string, userB: string): void {
    this.dmCalls.set(channelId, { channelId, userA, userB });
    // yeni arama: önceki aramadan kalan yayın izleyici durumu kapanır —
    // yoksa yayıncı yeni yayında hayalet izleyici görürdü
    this.clearStreamWatch(channelId, [userA, userB]);
  }

  /** user is leaving the call (or just disconnected) — end it for the peer too. */
  endDmCallFor(userId: string, reason: string): void {
    for (const [channelId, call] of this.dmCalls) {
      if (call.userA !== userId && call.userB !== userId) continue;
      const peer = call.userA === userId ? call.userB : call.userA;
      this.sendToUser(peer, { type: 'call:ended', channel_id: channelId, reason });
      this.dmCalls.delete(channelId);
    }
  }

  /** DM arama presence duyurusu (odadayım / odadan çıktım). Bayat "kapama"
   *  mesajları (sonraki bir aramadan kalan) yok sayılır. */
  setDmVoice(userId: string, channelId: string, peerId: string, on: boolean): void {
    const cur = this.dmVoice.get(userId);
    if (on) {
      this.dmVoice.set(userId, { channelId, peerId });
    } else {
      if (!cur || cur.channelId !== channelId) return;
      this.dmVoice.delete(userId);
    }
    this.sendToUser(peerId, { type: 'dm:voice', channel_id: channelId, user_id: userId, in: on });
    // DM aramasında yayın izleyicileri (stream_watch): (yeniden) katılan taraf
    // aramanın anlık görüntüsünü alır, aramadan ayrılanın izleyici girişleri
    // kapanır — topluluk odasındaki setVoice deseninin aynası
    if (on) this.sendStreamWatchSnapshotTo(userId, channelId);
    else this.dropStreamWatchers(userId, channelId, [peerId]);
  }

  /** soket düştü + grace doldu — presence'ı kaldır, peer'a haber ver */
  private dropDmVoiceFor(userId: string): void {
    const cur = this.dmVoice.get(userId);
    if (!cur) return;
    this.dmVoice.delete(userId);
    this.sendToUser(cur.peerId, { type: 'dm:voice', channel_id: cur.channelId, user_id: userId, in: false });
    this.dropStreamWatchers(userId, cur.channelId, [cur.peerId]);
  }

  /** DM aramasına (yeniden) katılan tarafa o aramanın yayın izleyici anlık
   *  görüntüsü. Artık aramada olmayan izleyici (bayat kayıt) burada elenir */
  private sendStreamWatchSnapshotTo(userId: string, channelId: string): void {
    const watch = this.streamWatch.get(channelId);
    if (!watch) return;
    for (const [streamer, watchers] of watch) {
      for (const w of [...watchers]) {
        if (this.dmVoice.get(w)?.channelId !== channelId) {
          watchers.delete(w);
          continue;
        }
        this.sendToUser(userId, {
          type: 'stream_watch',
          channel_id: channelId,
          streamer,
          watcher: w,
          on: true,
        });
      }
      if (watchers.size === 0) watch.delete(streamer);
    }
    if (watch.size === 0) this.streamWatch.delete(channelId);
  }

  /** register anlık görüntüsü: benim DM'lerimde hâlen aramada olan peers */
  private sendDmVoiceSnapshotTo(userId: string): void {
    for (const [uid, v] of this.dmVoice) {
      if (v.peerId === userId) {
        this.sendToUser(userId, { type: 'dm:voice', channel_id: v.channelId, user_id: uid, in: true });
      }
    }
  }

  /** register anlık görüntüsü: üyesi olunan toplulukların ses odalarındaki
   *  mevcut katılımcılar — voice:update frame'leri yalnız bu kullanıcıya */
  sendVoiceSnapshotTo(userId: string): void {
    const myCommunities = new Set(
      (
        db.prepare('SELECT community_id FROM members WHERE user_id = ?').all(userId) as {
          community_id: string;
        }[]
      ).map((r) => r.community_id),
    );
    for (const [communityId, byChannel] of this.voice) {
      if (!myCommunities.has(communityId)) continue;
      for (const [channelId, users] of byChannel) {
        this.sendToUser(userId, {
          type: 'voice:update',
          community_id: communityId,
          channel_id: channelId,
          participants: Array.from(users.entries()).map(([user_id, member]) => ({ user_id, ...member })),
        });
      }
    }
  }

  // --- aktiflik (presence): canlı WS varlığı — Discord yeşil nokta.
  // Sunucunun yönlendirme için zaten tuttuğu bağlantı bilgisinin
  // yayınlanması; kitle arkadaşlar + üyesi olunan toplulukların üyeleriyle
  // sınırlı (toplulukta olmayan yabancıya sızmaz).

  /** arkadaşlar + üyesi olunan toplulukların üyeleri (kendisi hariç) */
  private presencePeers(userId: string): string[] {
    const peers = new Set<string>();
    const friends = db
      .prepare(
        'SELECT user_b AS id FROM friends WHERE user_a = ? UNION SELECT user_a FROM friends WHERE user_b = ?',
      )
      .all(userId, userId) as { id: string }[];
    for (const f of friends) peers.add(f.id);
    const comms = db
      .prepare('SELECT community_id FROM members WHERE user_id = ?')
      .all(userId) as { community_id: string }[];
    for (const c of comms) {
      const ms = db
        .prepare('SELECT user_id FROM members WHERE community_id = ?')
        .all(c.community_id) as { user_id: string }[];
      for (const m of ms) peers.add(m.user_id);
    }
    peers.delete(userId);
    return [...peers];
  }

  private hasSocket(userId: string): boolean {
    for (const c of this.clients.values()) if (c.userId === userId) return true;
    return false;
  }

  /** ilk soket açıldı / son soket kapandı — kitleye duyur.
   *  explicit=true: kullanıcı başlatmalı geçiş (görünmez mod toggle) —
   *  privacy bucket'ı AŞAR, anında yayınlanır (pasif churn değil). */
  private broadcastPresence(userId: string, online: boolean, explicit = false): void {
    const now = Date.now();
    const last = this.presenceLastBroadcast.get(userId);
    if (!explicit && last != null && now - last < PRESENCE_BUCKET_MS) {
      this.pendingPresence.set(userId, online);
      if (!this.presenceTimers.has(userId)) {
        const timer = setTimeout(() => {
          this.presenceTimers.delete(userId);
          const pending = this.pendingPresence.get(userId);
          this.pendingPresence.delete(userId);
          if (pending != null) this.broadcastPresence(userId, pending);
        }, PRESENCE_BUCKET_MS - (now - last));
        timer.unref?.();
        this.presenceTimers.set(userId, timer);
      }
      return;
    }
    this.presenceLastBroadcast.set(userId, now);
    const payload = { type: 'presence:update', user_id: userId, online };
    const comms = db
      .prepare('SELECT community_id FROM members WHERE user_id = ?')
      .all(userId) as { community_id: string }[];
    for (const c of comms) this.broadcast(c.community_id, payload);
    this.sendToUsers(this.presencePeers(userId), payload);
  }

  /** bana relevant kişilerden kimlerin bağlı olduğu — F5'te ve arkadaşlık
   *  kabulünde çağrılır ki noktalar bayat kalmasın. Görünmez kullanıcılar
   *  listede yok — herkeste çevrimdışı görünürler. */
  presenceSnapshot(userId: string): void {
    const online: string[] = [];
    for (const p of this.presencePeers(userId)) {
      if (this.hidden.has(p)) continue;
      if (this.hasSocket(p)) online.push(p);
    }
    this.sendToUser(userId, { type: 'presence:snapshot', online });
  }

  /** görünmez modu değişti — çevrimiçiyse noktaları anında güncelle:
   *  gizlerken offline duyurusu, açarken online duyurusu gider */
  setPresenceHidden(userId: string, hidden: boolean): void {
    if (hidden === this.hidden.has(userId)) return;
    if (hidden) this.hidden.add(userId);
    else this.hidden.delete(userId);
    if (this.hasSocket(userId)) this.broadcastPresence(userId, !hidden, true);
  }

  setVoice(userId: string, nick: string, communityId: string, channelId: string, joined: boolean, deafened = false): void {
    let byChannel = this.voice.get(communityId);
    if (!byChannel) {
      byChannel = new Map();
      this.voice.set(communityId, byChannel);
    }
    let users = byChannel.get(channelId);
    if (!users) {
      users = new Map();
      byChannel.set(channelId, users);
    }
    if (joined) {
      users.set(userId, { nick, deafened });
      // odaya (re)katılan kullanıcının izleyici anlık görüntüsü — F5 sonrası
      // sayaç doğru kurulsun. Kitle tutarlı: relay de yalnız presence üyeleri.
      const watch = this.streamWatch.get(channelId);
      if (watch) {
        for (const [streamer, watchers] of watch) {
          for (const w of watchers) {
            this.sendToUser(userId, {
              type: 'stream_watch',
              channel_id: channelId,
              streamer,
              watcher: w,
              on: true,
            });
          }
        }
      }
    } else if (users.delete(userId)) {
      // odadan çıkan izleyici olamaz — sayaç girişlerini de kapat
      this.dropStreamWatchers(userId, channelId);
    }
    if (users.size === 0) {
      byChannel.delete(channelId);
      // oda boşaldı — o kanalın izleyici durumu da anlamını yitirdi
      this.streamWatch.delete(channelId);
    }
    if (byChannel.size === 0) this.voice.delete(communityId);
    this.broadcastVoice(communityId, channelId);
  }

  /** yayın izleyici sinyalinin kitlesi: topluluk ses odasında kanalın ses
   *  presence üyeleri (gönderen içinde — değilse null); DM aramasında aramanın
   *  iki tarafı — gönderen o aramada olmalı (dmVoice duyurusu). DM'de presence
   *  haritası yok, kimlik arama odasında olmaktan gelir. */
  private streamWatchAudience(watcherId: string, channelId: string): string[] | null {
    const members = this.voiceChannelMembers(channelId);
    if (members) return members.includes(watcherId) ? members : null;
    const dm = this.dmVoice.get(watcherId);
    if (!dm || dm.channelId !== channelId) return null;
    return [watcherId, dm.peerId];
  }

  /** kanalın yayın izleyici durumunun tamamını kapat; kitleye her giriş için
   *  on:false duyurusu gider (istemci haritası bayat kalmasın) */
  private clearStreamWatch(channelId: string, audience: string[]): void {
    const byStreamer = this.streamWatch.get(channelId);
    if (!byStreamer) return;
    this.streamWatch.delete(channelId);
    if (audience.length === 0) return;
    for (const [streamer, watchers] of byStreamer) {
      for (const watcher of watchers) {
        this.sendToUsers(audience, {
          type: 'stream_watch',
          channel_id: channelId,
          streamer,
          watcher,
          on: false,
        });
      }
    }
  }

  /** kanalın ses presence üyeleri (user_id listesi); kanal ses odası değilse
   *  null — DM aramaları presence haritasında yaşamaz (orada stream_watch yok) */
  private voiceChannelMembers(channelId: string): string[] | null {
    for (const byChannel of this.voice.values()) {
      const users = byChannel.get(channelId);
      if (users) return [...users.keys()];
    }
    return null;
  }

  /** yayın izleyici sinyali (stream_watch) — gönderen kanalın ses presence'ında
   *  olmalı; kitle yalnız aynı kanalın ses üyeleri (voice_state deseninin
   *  aynası). LiveKit identity kullanıcı kimliğidir. */
  setStreamWatch(watcherId: string, channelId: string, streamer: string, on: boolean): void {
    const members = this.streamWatchAudience(watcherId, channelId);
    if (!members || !members.includes(streamer) || streamer === watcherId) return;
    let byStreamer = this.streamWatch.get(channelId);
    if (!byStreamer) {
      byStreamer = new Map();
      this.streamWatch.set(channelId, byStreamer);
    }
    let watchers = byStreamer.get(streamer);
    if (!watchers) {
      watchers = new Set();
      byStreamer.set(streamer, watchers);
    }
    if (on) watchers.add(watcherId);
    else {
      watchers.delete(watcherId);
      if (watchers.size === 0) byStreamer.delete(streamer);
      if (byStreamer.size === 0) this.streamWatch.delete(channelId);
    }
    this.sendToUsers(members, {
      type: 'stream_watch',
      channel_id: channelId,
      streamer,
      watcher: watcherId,
      on,
    });
  }

  /** kullanıcı kanal ses presence'ından düştü (ayrılma / socket+grace bitti) —
   *  izleyici girişlerini kapat, kalan üyelere on:false duyurusu git ki
   *  yayıncının sayacı bayat kalmasın */
  private dropStreamWatchers(userId: string, channelId: string, audience?: string[]): void {
    const byStreamer = this.streamWatch.get(channelId);
    if (!byStreamer) return;
    const members = audience ?? this.voiceChannelMembers(channelId)?.filter((m) => m !== userId) ?? [];
    for (const [streamer, watchers] of byStreamer) {
      if (streamer === userId) {
        byStreamer.delete(streamer);
        for (const watcher of watchers) {
          this.sendToUsers(members, { type: 'stream_watch', channel_id: channelId, streamer, watcher, on: false });
        }
        continue;
      }
      if (!watchers.delete(userId)) continue;
      if (watchers.size === 0) byStreamer.delete(streamer);
      if (members.length > 0) {
        this.sendToUsers(members, {
          type: 'stream_watch',
          channel_id: channelId,
          streamer,
          watcher: userId,
          on: false,
        });
      }
    }
    if (byStreamer.size === 0) this.streamWatch.delete(channelId);
  }

  private broadcastVoice(communityId: string, channelId: string): void {
    const users = this.voice.get(communityId)?.get(channelId);
    const participants = users
      ? Array.from(users.entries()).map(([user_id, member]) => ({ user_id, ...member }))
      : [];
    this.broadcast(communityId, {
      type: 'voice:update',
      community_id: communityId,
      channel_id: channelId,
      participants,
    });
  }

  // --- /api/stats sayaçları (kapasite takibi) ---
  openSockets(): number {
    return this.clients.size;
  }

  voicePeers(): number {
    let n = 0;
    for (const byChannel of this.voice.values()) for (const users of byChannel.values()) n += users.size;
    return n;
  }

  dmCallCount(): number {
    return this.dmCalls.size;
  }
}

export const hub = new Hub();
