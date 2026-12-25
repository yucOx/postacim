import path from 'node:path';
import { fileURLToPath } from 'node:url';

const num = (v: string | undefined, d: number): number =>
  v !== undefined && !Number.isNaN(Number(v)) ? Number(v) : d;

// default: <repo>/server/data — independent of the process cwd
const defaultDataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');

// Secrets that ship in examples/docs — anyone can mint room tokens with them
const KNOWN_WEAK_SECRETS = new Set([
  '',
  'devkey',
  'secret',
  'awesomekey', // livekit --dev default
  'pgv-dev-secret-please-change-me-0123456789abcdef', // .env.example value
]);

const livekitSecret = process.env.LIVEKIT_SECRET ?? '';
if (
  KNOWN_WEAK_SECRETS.has(livekitSecret) &&
  process.env.PGV_ALLOW_DEV_LIVEKIT !== '1' // local-dev escape hatch
) {
  console.error(
    '[postacim] LIVEKIT_SECRET eksik veya bilinen bir örnek değer — canlı ortamda herkes oda tokenı üretebilir.\n' +
      'Güçlü bir çift üret:  docker run --rm livekit/livekit-server:v1.13.1 generate-keys\n' +
      'Değerleri .env dosyasına yaz (LIVEKIT_API_KEY + LIVEKIT_SECRET, livekit ve server birlikte kullanır).\n' +
      'Yalnız yerel geliştirme için: PGV_ALLOW_DEV_LIVEKIT=1',
  );
  process.exit(1);
}

export const config = {
  port: num(process.env.PORT, 4000),
  dataDir: process.env.DATA_DIR ?? defaultDataDir,
  livekitUrl: process.env.LIVEKIT_URL ?? 'http://localhost:7880',
  // Server-side LiveKit API endpoint. Browser-facing LIVEKIT_URL may be a
  // reverse-proxy path and cannot be used for RoomService calls.
  livekitInternalUrl: process.env.LIVEKIT_INTERNAL_URL ?? process.env.LIVEKIT_URL ?? 'http://localhost:7880',
  livekitApiKey: process.env.LIVEKIT_API_KEY ?? 'devkey',
  livekitSecret,
  // kill switch: SCREEN_SHARE=off → voice tokens drop the screen_share publish
  // source; clients physically cannot publish a stream (UI hides it too loose
  // to trust — the token is the enforcement point)
  screenShareEnabled: process.env.SCREEN_SHARE !== 'off',
  /** onion-only deployment: media would bypass Tor, so refuse voice/video. */
  torOnly: process.env.POSTACIM_ONION_ONLY === '1',
  // default 7 days — a stolen cookie's validity window; SESSION_TTL_DAYS env overrides
  sessionTtlDays: num(process.env.SESSION_TTL_DAYS, 7),
  /** optional Cloudflare Turnstile — unset secret disables the check entirely
   *  (self-hosted/LAN deployments run with no third-party dependency) */
  turnstileSecret: process.env.TURNSTILE_SECRET ?? '',
  // env override exists for tests: point it at an offline mock of siteverify
  turnstileVerifyUrl:
    process.env.TURNSTILE_VERIFY_URL ?? 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  /** dev/testing knob — keep 3 in production */
  registerRatePerHour: num(process.env.REGISTER_RATE_PER_HOUR, 3),
  /** kaybolan mesajlar janitor süpürme aralığı (ms); testlerde kısaltılır */
  messageTtlSweepMs: num(process.env.MESSAGE_TTL_SWEEP_MS, 3_600_000),
  /** şifreli dosya eki bayt tavanı — PGV_MAX_ATTACHMENT_MB env'i ile ayarlanır;
   *  üstü istek 413. Sunucu içeriği görmez, yalnız boyutu taşır */
  maxAttachmentMb: num(process.env.PGV_MAX_ATTACHMENT_MB, 8),
  /** ek saklama süresi (gün) — PGV_ATTACHMENT_RETENTION_DAYS; 0 = süresiz
   *  (self-host istediği kadar tutsun). Süre dolan blob janitorla silinir,
   *  mesaj zarfı kalır (tombstone yok) */
  attachmentRetentionDays: num(process.env.PGV_ATTACHMENT_RETENTION_DAYS, 30),
  /** kullanıcı başına saklanan toplam ek baytı (MB) — PGV_USER_ATTACHMENT_QUOTA_MB;
   *  0 = sınırsız. Kota SUM(size): retention eskiyi sildiğinden kayar pencere */
  userAttachmentQuotaMb: num(process.env.PGV_USER_ATTACHMENT_QUOTA_MB, 200),
  /** sunucu geneli ek deposu tavanı (MB) — PGV_TOTAL_ATTACHMENT_QUOTA_MB;
   *  0 = sınırsız. Disk doldurma saldırısına karşı son savurma */
  totalAttachmentQuotaMb: num(process.env.PGV_TOTAL_ATTACHMENT_QUOTA_MB, 2048),
  /** ek retention süpürme aralığı (ms); testlerde kısaltılır */
  attachmentSweepMs: num(process.env.PGV_ATTACHMENT_SWEEP_MS, 3_600_000),
  /** dev/testing knob — keep 10 in production: login geri çekilmesindeki
   *  pencere içi cezasız hata hakkı (LOGIN_FAIL_FREE) */
  loginFailFree: num(process.env.LOGIN_FAIL_FREE, 10),
  /** set 1 when the app sits behind a Cloudflare proxy: rate limits and the
   *  Turnstile remoteip then use the CF-Connecting-IP header (the real client)
   *  instead of the CF edge IP nginx forwards. Only enable it when the server
   *  is reachable ONLY through Cloudflare — a direct client could forge the header. */
  trustCfConnectingIp: process.env.PGV_TRUST_CF_IP === '1',
  // Browser cookies must never be issued without Secure in a production
  // deployment. Set PGV_REQUIRE_HTTPS=1 when TLS terminates upstream.
  requireHttps: process.env.PGV_REQUIRE_HTTPS === '1' || process.env.NODE_ENV === 'production' && process.env.PGV_REQUIRE_HTTPS !== '0',
  // Production trusts forwarded headers only from the local reverse proxy.
  // Development keeps historical X-Forwarded-For test behavior.
  trustProxy: process.env.NODE_ENV !== 'production' || process.env.PGV_TRUST_PROXY === '1',
};

/** the client IP to bucket on: CF-Connecting-IP when behind Cloudflare, else
 *  the trustProxy-resolved address */
export function clientIp(req: { ip: string; headers: Record<string, unknown> }): string {
  if (config.trustCfConnectingIp) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf) return cf;
  }
  return req.ip;
}
