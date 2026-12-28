# Faz 6 — Sealed Sender

> **Durum (2026-12-27):** Sealed sender devre dışı bırakıldı ve bu not tarihçe olarak saklanıyor. Güncel akış sunucunun gerçek gönderen kaydını tutar; aşağıdaki V6 tasarımı artık geçerli değildir.

## W3-0 envanter (tarihsel)

Bu faz sender kimliğini mesaj payload'ına taşır. Sunucu ciphertext'i açamaz. V6 aktifken sender attribution server API/WS metadata'sından çıkarılır. Recipient context, kanal/DM ve zaman metadata'sı kalır.

| Yüzey | Mevcut durum | V6 kararı |
|---|---|---|
| `messages.sender_id` | Kanal mesajında sender hesabı, `users` join'i | Yeni sealed mesajda fiziksel `__sealed__` sentinel, API'de `null`; eski satırlar korunur |
| `dm_messages.sender_id` | DM sender hesabı | Aynı sentinel/API `null` davranışı |
| `gdm_messages.sender_id` | GDM sender hesabı | Aynı sentinel/API `null` davranışı |
| `nick` / `reply_nick` | Server `users` join'i ile üretiliyor | V6 mesajında `null`; client payload sender'ı açıp yerel üye cache'inden nick çözer |
| `channel_id` / DM ID | Recipient context olarak server'da görünür | Kalır. Bu faz kanal veya DM ilişkisinin gizlenmesini hedeflemez |
| `sent_at`, boyut, `client_id`, TTL | Delivery, replay ve expiry metadata'sı | Kalır. Sender'a doğrudan bağlanmadığı için bu fazda değişmez |
| WS `message:new`, `dm:message`, `gdm:message` | `sender_id` ve `nick` frame'de taşınıyordu | V6 frame'de `null`; client decrypt sonucu sender kullanır. Eski frame fallback'i korunur |
| Rate limit | Authenticated session hash'i ile user bucket, mesaj POST 60/dk | Kalır. Bu henüz anonymous ingress değildir, operatör request session'ından sender'ı ilişkilendirebilir |
| Attachment quota/ownership | `attachments.sender_id` ve kullanıcı kotası | Kalır. W3-3 capability tasarımına kadar sender metadata'sı bu yüzeyde kapanmaz |
| Edit | Server `sender_id` ile yetki kontrolü | V6 sender-only edit UI'da devre dışı. V5 ve eski mesajlar çalışır |
| Delete for everyone | Server `sender_id` ile yetki kontrolü | V6 sender-only delete UI'da devre dışı. W3-3 capability kapısı |
| Delete for me | Client-local | Kalır |
| Reply | Server `reply_nick` çözüyor | Bu fazda reply semantiği değiştirilmez. V6 reply uyumu W3-3 yüzeyidir |
| Receipts/unread | Mevcut metadata ve client davranışı | Değişmez. W3-3'te sender bağımlılıkları ayrıca ele alınır |
| Voice/LiveKit | LiveKit identity ve `voice:attest` sender attribution taşır | Bu faz kapsamı dışında kalır |

### Server storage kararı

Mevcut SQLite tabloları `sender_id TEXT NOT NULL` olarak yaratılmıştır. Bu faz açık migration istemediği için fiziksel satırda `__sealed__` sentinel kullanılır. List ve delivery yanıtları sentinel'i `sender_id: null`, `nick: null` olarak map eder. Bu, uygulama/API seviyesinde sender alanını kapatır; DB dump'ı inceleyen operatör sentinel satırın sealed olduğunu görür. Gerçek nullable kolon ve sender capability modeli W3-3 migration kapısıdır.

## W3-1 V6 inner envelope

V5 AEAD payload'ı korunur. V6, payload magic byte `0x06` kullanır. Şifreli JSON gövdesine şu alan eklenir:

```json
{
  "t": "msg",
  "body": "...",
  "sent": 0,
  "ratchet": { "i": 0 },
  "device_id": "...",
  "sender_id": "..."
}
```

`sender_id` payload içindedir. AAD düzeni değişmez. Participant-MAC girdisi sender binding'i kullanmaya devam eder. Alıcı:

1. kanal/DM epoch anahtarını seçer
2. olası üyelerin sender adaylarıyla V6 AEAD'i dener
3. payload `sender_id` değerini adayla eşleştirir
4. mevcut MAC'i sender/device/step binding'iyle doğrular
5. uyuşmazlıkta `DecryptError` üretir

V5, V4 ve eski magic yolları okunmaya devam eder.

Cutover sabiti:

```text
V5_V6_CUTOVER_MS = 2026-12-26T00:00:00Z
```

Cutover öncesi sender alanı server'a gönderilen eski akışta kalır. Cutover sonrasında yeni mesaj isteği `sealed_sender` işareti taşır ve server sender kolonunu sentinel'e çevirir.

## Delivery davranışı

- V6 DB/API/WS satırında sender yoktur.
- Client sender'ı decrypt sonucu `DisplayMessage.senderId` içine koyar.
- Client nick'i DM/GDM/community member cache'inden çözer.
- Server plaintext invariant korunur. Server yeni payload'ı açmaz ve inner `sender_id` doğrulamaz.
- (Tarihsel V6 davranışı) Server, v6 sender'ı sahteleyemez veya doğrulayamaz. Bu doğrulama participant-MAC ve alıcı key state'ine aittir.

## Edit/delete kararı

V6 mesajlarında sender-only edit/delete bu fazda gönderilmez. UI sender-only edit/delete aksiyonlarını kapatır. V5 ve eski mesajların mevcut davranışı korunur. Server endpoint'lerinin sender authorization modeli W3-3'te capability tasarımı olmadan değiştirilmez.

## Kalan sender sızıntıları

Bu faz tam Signal sealed sender değildir:

- authenticated POST session'ı server operatörüne gönderici ilişkisi verebilir
- IP, timing, request log korelasyonu kapanmaz
- attachment quota/ownership sender hesabına bağlı kalır
- voice/LiveKit identity sealed değildir
- anonymous credential veya ayrı relay/ingress yoktur
- reply/receipts/unread yüzeyleri W3-3'te ele alınır

## Kalan fazlar

- **W3-2** DM delivery/history sender alanı temizliği ve client fallback sertleştirmesi
- **W3-3** edit/delete/attachment capability tasarımı, reply/receipt/unread incelemesi
- **W3-4** anonymous credential issuance ve replay kontrolü
- **W3-5** GDM/channel üyelik credential'ları ve revocation
- **W3-6** authenticated ingress ile relay ayrımı, IP/session korelasyon azaltımı
- **W3-7** tam sealed sender kriptografik ve operasyonel audit

## W3-2 DM sealed delivery kararı

## W3-3 capability ve grup aktörü kararı

V6 gönderimi 32 bayt rastgele bearer capability üretir. Server capability'yi opaque kolon olarak saklar. Edit ve delete endpoint'leri sealed satırda `sender_id` yerine capability eşleştirir. Delete tombstone işlemi capability'yi atomik olarak NULL'lar, böylece token tekrar kullanılamaz. Client token'ı `client_id` anahtarıyla localStorage'da tutar. Bu token cihaz erişimi olan kişinin kendi mesajını düzenleyip silebilmesini sağlar, sender identity'yi server'a açıklamaz.

V5 ve eski satırlar sender-based authorization kullanır. Kanal/GDM reaction actor'ı görünür kalır. Bu grup içi ürün davranışıdır ve Signal grup reaction semantiğiyle uyumludur. Anonymous credential veya tam senderless grup reaction bu fazın hedefi değildir.

Attachment ownership ve quota authenticated sender hesabına bağlı kalır. Bu yapısal sınır W3-4 anonymous ingress/capability çalışmasına bırakılmıştır.

### Reply

V6 mesajı reply hedefinin sender kimliğini `reply_sender_id` olarak şifreli payload'a ekler. Server sealed satırlarda `reply_nick` üretmez ve API/WS yanıtında `null` döner. Client decrypt sonrası hedef sender'ı DM member cache'inden nick'e çevirir. `reply_to` message id metadata'sı kalır.

V5 ve eski mesajlar mevcut `reply_nick` fallback'iyle okunur.

### Reactions

DM `reaction:update` frame'lerinde `user_id` ve `nick` artık gönderilmez. DM iki katılımcılı olduğundan alıcı, authenticated request'in peer'i olduğunu zaten bilir. History response yalnız `emoji`, `count`, `me` taşır.

Channel ve GDM reaction actor metadata'sı bu fazda açık kalır. Bunlar W3-3/anonymous credential kapısında ele alınacak.

### Read/receipt state

Mevcut DM read/receipt davranışı değiştirilmedi. DM'de yalnız iki aday bulunduğu için receipt'in karşı taraf tarafından üretildiği zaten çıkarılabilir. Bu metadata yapısal olarak sender anonymity sağlamaz, fakat yeni bir sender alanı eklememesi nedeniyle bu fazda kabul edildi. Voice/LiveKit identity de açık kalır.

## W3-2 kapanan ve açık yüzeyler

| Yüzey | Sonuç |
|---|---|
| DM history sender/nick | KAPANDI, V6 payload decrypt sonucu client'ta çözülür |
| DM WS sender/nick | KAPANDI |
| DM reply nick | KAPANDI, V6 reply sender payload içinde |
| DM reaction actor WS | KAPANDI, actor alanları çıkarıldı |
| DM reactions history | Sayım ve `me` kalır; actor listesi yok |
| DM receipts/read state | DEĞİŞMEDİ; iki kişili yapı nedeniyle yapısal aday sızıntısı |
| GDM/channel reaction actor | AÇIK, W3-3 |
| Edit/delete sender authorization | AÇIK, W3-3 capability tasarımı |
| Attachment ownership/quota | AÇIK, W3-3 |
| Voice/LiveKit identity | AÇIK, ayrı kapı |
| IP/session/timing korelasyonu | AÇIK, anonymous ingress olmadan kapanmaz |
