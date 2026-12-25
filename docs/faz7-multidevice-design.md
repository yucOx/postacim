# Faz 7 — Çoklu cihaz (multi-device) tasarımı

> MLS tetikleyicisi yeniden doğrulandı (Faz 6 kapatılırken): openmls-wasm
> hâlâ "Experiment", `wasm32-unknown-unknown` ana tabloda "Unsupported, but
> built on CI", IndexedDB storage dokümante değil, stabil sürüm + storage
> docs + resmî npm paketi yok. Faz 5 (c+) kararı korundu: hafif çift-DH
> ratchet + per-cihaz uzantısı.

## Kapsam

- **Kapatır:** "Tek kimlik blob'u (cihaz iptali yok)" (README Bilinen sınırlar)
- **Açar:** cihaz listesi UI, cihaz linking (WS tabanlı onay, MVP), cihaz iptali
  = identity rotation, per-cihaz DH step state, per-cihaz fingerprint

## Cihaz modeli

- Her cihaz bağımsız X25519 + Ed25519 keypair taşır (kendi blob'u, kendi
  IndexedDB'si, kendi DH step state'i)
- Kullanıcı kimliği = `users` satırı (mevcut) + `users_devices` tablosu (yeni,
  v17)
- **Primary cihaz**: hesabı ilk açan cihaz (kayıt anındaki) — yetki sahibi:
  diğer cihazları onaylar/iptal eder
- **Linked cihaz**: primary tarafından onaylanmış ek cihazlar — mesaj
  okuyabilir/yazabilir, cihaz iptal edemez (yetki yalnız primary'da)

### Geriye uyumluluk

- `users.public_key` / `users.sign_public_key` korunur (eski blob v2
  okunmaya devam eder)
- Eski tek-cihaz hesaplar `users_devices`'e otomatik backfill ile "primary"
  cihaz olarak yazılır (migration v17)
- Yeni cihazlar eklenince peer'lar onları `users_devices.public_key` üzerinden
  tanır (bootstrap'taki `public_keys` map'i cihaz public key'lerini de içerir)

## v3 blob (genişletilmiş kimlik blob'u)

Mevcut v2 = `0x02 ‖ X25519 priv (32) ‖ Ed25519 priv (64)`.
**v3 = `0x03 ‖ X25519 priv (32) ‖ Ed25519 priv (64) ‖ device_id (16B random)`**.

- `device_id` UUIDv4-benzeri 16 byte — cihazı tekil tanımlar
- v1/v2 blob'lar hâlâ açılır; `device_id` eksikse cihaz primary sayılır
  (geriye uyumluluk şartı: eski kullanıcılar cihaz iptaline kadar primary)

## Uygulama durumu ve linking protokolü

Blob provision, bağımsız linked login ve device-bound revoke uygulanmıştır. Primary onayında rastgele 32B `device_secret` üretilir. Secret yalnız ECDH ile türetilen XChaCha20-Poly1305 transfer zarfında taşınır. `authMaterial` bu zarfa hiçbir zaman girmez. Joinee secret'tan blob KEK'i ve ayrı device-auth Ed25519 keypair'i türetir, v3 identity blob'u ile `device_auth_public_key` değerini finish isteğinde gönderir. Secret, PRF destekli cihaz kilidiyle sarılı biçimde localStorage'da tutulabilir.

Eski tasarımdaki authMaterial-tabanlı zarf zinciri geçersizdir. Güncel zincir şöyledir:

- transfer KEK'i `H("postacim/device-transfer/v1" || ECDH || user_id || primary_device_id || device_id)`
- blob KEK'i `H("postacim/device-kek/v1" || device_secret || user_id || device_id)`
- device-auth seed'i `H("postacim/device-auth/v1" || device_secret || user_id || device_id)`

WS tabanlı MVP yanında async/off-band QR linking uygulanmıştır. Primary 10 dakikalık, DB'de yalnız SHA-256 token hash'i tutulan davet üretir. Joinee token'ı claim eder, primary daha sonra versioned Ed25519 transcript ile opak envelope'u onaylar. İki taraf token hash'i, cihaz kimlikleri ve envelope alanlarından `deriveLinkSas` ile aynı dört emojiyi zorunlu karşılaştırır. Joinee onay sonrası polling ile envelope'u alır, finish atomik consume edilir. Kamera yoksa manuel token girişi kullanılır.

Akış `POST /devices/link/start {name, device_id, ephemeral_pub}` veya QR `/devices/link/qr/start` → `/claim` ile başlar. Primary `device:link_request` ya da QR pending kaydını alır ve versioned transcript imzasıyla zarfı onaylar. Joinee zarfı açar, zorunlu SAS karşılaştırmasını geçer, blob'u üretir ve `POST /devices/link/finish` ile kaydeder. Server yalnız opak ciphertext ve public key görür. Linked login `GET /auth/device-challenge` → Ed25519 proof → `/auth/login` (`device_id`, `challenge`, `device_proof`) zincirini kullanır.

## Cihaz iptali (identity rotation)

`POST /devices/:id/revoke`:

- Kullanıcının **primary** cihazında yeni X25519 + Ed25519 keypair üret
- Tüm DM/kanal/gdm `wrapped_keys` yeni public key'e yeniden sar
- `key_log`'a yeni satır (imza anahtarı dahil) — public key değişimi kanıtlı
- Tüm peer'lara WS ile yeni public key bildirimi (mevcut `dh_update`
  frame'i genişletilir veya yeni `device:rotated` frame'i)
- İptal edilen cihaz artık yeni mesajları açamaz (eski private'ı yeni DH
  çıktısını üretemez), eski mesajlar eski anahtarla okunabilir kalır (eski
  epoklar `wrapped_keys`'te mevcut)

**Yetki:** yalnız primary cihaz revoke edebilir. Joinee'lerin revoke
yetkisi YOK.

## Per-cihaz DH step state

Mevcut `loadDhStep(channelId, version)` → `localStorage.pgv.dhstep.${channelId}.${version}`.
Yeni: `loadDhStep(channelId, version, deviceId)` → ad alanı
`pgv.dhstep.${channelId}.${version}.${deviceId}`.

- Primary cihaz (eski hesaplar): `deviceId = 'primary'` alias'ı kullanır
  (geriye uyumluluk — mevcut ad alanıyla birebir aynı yere yazar)
- Yeni cihazlar: `deviceId = gerçek cihaz UUID`
- Aynı kullanıcının farklı cihazları farklı ephemeral → farklı DH pub → DH
  çıktısı farklı → alıcı bunları ayrı gönderici sayar (header'daki DH pub
  farklı). `dh_update` zaten her cihaz bağımsız pin'i destekler (5d).

## Per-cihaz fingerprint

Mevcut `fingerprintPair(myPublicKey, peerPublicKey, mySignPublicKey, peerSignPublicKey)`.
Aynı mantık — peer'ın `users_devices.public_key` + `users_devices.sign_public_key`
ile çalışır. Primary ve joinee'lerin farklı sayıları olur (farklı X25519 +
Ed25519 çiftleri).

UI: Ayarlar → Güvenlik → "Cihazlar" sekmesi → her cihaz için kısa fingerprint
(4 grup × 4 hex) + "bu cihazın tam güvenlik numarası" toggle.

## Sunucu invariant'ları (uygulama)

- **Sunucu plaintext görmez**: `identity_blob` ciphertext olarak saklanır; device_secret ve private key ağdan geçmez
- **Sunucu private key saklamaz**: `users_devices` public key, ciphertext blob ve cihaz metadata taşır; blob içeriğini açamaz
- **WS relay only**: `device:link_request` / `device:link_approved` /
  `device:rotated` çerçeveleri sunucu tarafından yorumlanmaz

## DB şeması (v27)

```sql
CREATE TABLE users_devices(
  id TEXT PRIMARY KEY,             -- cihaz UUID
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,              -- kullanıcının verdiği cihaz adı
  x25519_public_key TEXT NOT NULL,
  ed25519_public_key TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,  -- 1 = hesabı açan cihaz
  linked_at INTEGER NOT NULL,      -- ilk kayıt/linking zamanı
  last_seen_at INTEGER,            -- WS bağlantısı (opsiyonel, güncelleme)
  revoked_at INTEGER,              -- iptal zamanı (NULL = aktif)
  identity_blob TEXT,
  identity_blob_version INTEGER NOT NULL DEFAULT 0,
  blob_created_at INTEGER,
  device_auth_public_key TEXT
);
CREATE INDEX idx_users_devices_user ON users_devices(user_id) WHERE revoked_at IS NULL;
```

QR davetleri `qr_link_invites` tablosunda token hash'i, expiry, claim/approval/consume zamanları ve opak envelope alanlarıyla tutulur. Private materyal veya blob plaintext'i saklanmaz.

**Backfill (v17'in CREATE TABLE'ından sonra):** `INSERT INTO users_devices
SELECT ...` mevcut kullanıcılar için primary satır. `id = 'legacy_primary'`
veya `randomUUID()` — geriye uyumluluk için stable `id` üretmek lazım
(identity blob'taki `device_id` ile eşleşme).

## API yüzeyleri

- `GET /api/devices` — kullanıcının aktif cihaz listesi (id, name, public keys, is_primary, linked_at, last_seen_at). Authed.
- `POST /api/devices/link/start` — joinee ephemeral public + name → link_token. Authed.
- `POST /api/devices/link/approve` — primary onayı (link_token). Authed + primary only.
- `POST /api/devices/link/finish` — joinee identity submission (link_token, public keys, encrypted_blob). Authed.
- `POST /api/devices/:id/revoke` — cihaz iptali (rekey tetikler). Authed + primary only.

## WS frame'leri

- `device:link_request { device_name, ephemeral_pub, fingerprint }` — primary'a
- `device:link_approved { approval (signed), shared_secret_hint }` — joinee'e
- `device:rotated { new_public_key, new_sign_public_key }` — tüm peer'lara
  (kullanıcının key_log'una yeni satır düştü)

## Threat model — neyi kapatır, neyi kapatmaz

**Kapanır:** tek kimlik blob'u (cihaz iptali yok) — cihaz kaybında hesap
kilitli kalır riski. İptal edilen cihaz yeni mesajları okuyamaz.

**Dürüst sınırlar (kapanmaz):**
- Linking sırasında iki cihaz aynı anda açık olmalı (MVP). QR tabanlı
  async linking roadmap'te (out-of-band verification için ek protokol gerekir)
- Primary cihazın tamamen kaybı = hesap erişilemez (mevcut tek-cihaz model
  ile aynı risk). Kurtarma ifadesi hâlâ tek çıkış (identity'yi yeni cihazda
  geri yükle)
- Sunucu primary'ın onayını taklit edemez (Ed25519 imzası doğrulanır) AMA
  primary'ı zaten ele geçirmişse sunucu joinee'leri de onaylatabilir (bilinen
  cihaz güvenlik sınırı)
- Per-cihaz DH step state reload sonrası kaybolur (5c ile aynı) — yeni
  adım otomatik tetiklenir

## Testler

- v3 blob açma/kapama + geriye uyumluluk (v1/v2 açılır)
- Linking flow: ephemeral DH türetme, shared secret iki tarafta aynı,
  imza doğrulama, sahte primary reddi
- Cihaz iptali: rekey tüm kanallarda, iptal edilen cihaz yeni mesajı
  açamaz (negatif)
- Per-cihaz DH step: aynı channel + farklı deviceId = farklı ephemeral
- Per-cihaz fingerprint: iki farklı cihaz = farklı sayı
- Sunucu: `users_devices` CRUD, primary constraint, revoke rekey kanıtı
- WS relay: link_request yalnız primary'a, link_approved yalnız joinee'e

## Spec uyumu

- Mevcut F5 per-sender modeli: cihaz = ayrı gönderici sayılır (farklı DH
  pub başlığı). peer tarafında `signkeys` zaten birden çok public kabul
  eder (5d test vektörü).
- Mevcut F5d dh_update: cihaz iptalinde tetiklenen `device:rotated` mevcut
  `dh_update` duyurusuyla aynı kanaldan gider (genişletilmiş payload).
- Mevcut F6 key gossip: her cihaz kendi keylog kontrolünü yapar
  (`runKeyLogCheck` userId + publicKey ile, cihaz public key'i parametre).
