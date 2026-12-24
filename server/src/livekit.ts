import { AccessToken, RoomConfiguration, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { config } from './config.js';

// Offline-signed JWT: the server never talks to livekit-server for this.
export async function mintVoiceToken(
  user: { id: string; nick: string },
  channelId: string,
  version?: number,
): Promise<string> {
  const at = new AccessToken(config.livekitApiKey, config.livekitSecret, {
    identity: user.id,
    name: user.nick,
    // short-lived: tokens are stateless, so a kicked member could otherwise
    // reconnect to the room with a stale one for the full TTL. 2m bounds that
    // window; legit clients mint a fresh token on every join.
    ttl: '2m',
  });
  at.addGrant({
    room: roomName(channelId, version),
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    // SCREEN_SHARE=off → screen_share publish physically impossible
    ...(config.screenShareEnabled
      ? {}
      : { canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE] }),
  });
  // room-level resource caps (ilk günden sıkı: kullanıcı arttıkça gevşet)
  at.roomConfig = new RoomConfiguration({
    // 2 vCPU/3 GB hedefi: SFU 12 kişilik odada rahat, 12×11=132 stream
    // sunucudan geçer. 25 kişilik oda 600 stream = CPU tavan. Aşılırsa
    // LiveKit join'i reddeder (4xx — UI toast'a düşer).
    // 12 soft = "rahat"; >12 = "performans düşer" uyarısı olarak da
    // düşünülebilir ama burada hard sınır.
    maxParticipants: 12,
    // boşalan oda 5 dk sonra kapanır — hayalet oda yok
    emptyTimeout: 300,
  });
  return at.toJwt();
}

// Keep DM names stable. Each community epoch gets a separate room, so a
// delayed shutdown or outstanding grant can only affect the previous epoch.
function roomName(id: string, version?: number): string {
  return version == null ? `ch_${id}` : `ch_${id}_v${version}`;
}

export async function closeVoiceRoom(channel: { id: string; key_version: number }): Promise<void> {
  const name = roomName(channel.id, channel.key_version);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const svc = new RoomServiceClient(config.livekitInternalUrl, config.livekitApiKey, config.livekitSecret);
      await svc.deleteRoom(name);
      return;
    } catch (error) {
      if ((error as { status?: number }).status === 404) return;
      if (attempt < 2) await new Promise<void>(resolve => setTimeout(resolve, 300 * (attempt + 1)).unref());
    }
  }
  console.warn('LiveKit room shutdown failed after retries');
}

// Aggregate SFU load for /api/stats — room + participant totals. Callers
// tolerate failure (SFU down must not break the stats endpoint).
export async function livekitStats(): Promise<{ rooms: number; participants: number }> {
  const svc = new RoomServiceClient(config.livekitInternalUrl, config.livekitApiKey, config.livekitSecret);
  const rooms = await svc.listRooms();
  return {
    rooms: rooms.length,
    participants: rooms.reduce((n, r) => n + (r.numParticipants ?? 0), 0),
  };
}
