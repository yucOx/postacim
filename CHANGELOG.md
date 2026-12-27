# Sürüm notları

Biçim: [Keep a Changelog](https://keepachangelog.com/tr/1.1.0/) — kategoriler
Eklenen / Değişen / Düzeltilen / Güvenlik. Her `v*` tag'i CI'da web bundle SHA
manifest'i üretilir (bkz. README "Doğrulama"); sürüm kesme kararı sahipte.

## [Unreleased]

- **Düzeltildi:** Sealed-sender v6 DM zarfları tüm istemcilerde okunamazdı. DH decrypt yolu gönderen aday taraması, imza doğrulaması ve v6 çerçeve kabulüyle dört katmanda onarıldı. (2db1b45, 9cc3329, ca78916, 81a55f0)
- **Fixed:** Sealed-sender v6 DM envelopes were unreadable across clients. The DH decrypt path was repaired across four layers with sender-candidate scanning, signature verification and v6 frame acceptance. (2db1b45, 9cc3329, ca78916, 81a55f0)
- **Düzeltildi:** Bootstrap tamamlanmadan gelen WS mesajları kalıcı olarak okunamaz kalıyordu. `pendingRaw` ve `redecryptPending` ile anahtarlar geldikten sonra yeniden çözümleme eklendi. (47f56bd)
- **Fixed:** WS messages arriving before bootstrap could remain permanently unreadable. `pendingRaw` and `redecryptPending` now retry decryption after keys arrive. (47f56bd)
- **Güvenlik:** Cihaz-bağlı blob yeniden kimlik doğrulamasında kimlik anahtarı eşleşmezse oturum artık sessizce kabul edilmiyor, fail-loud davranıyor. (a940c08)
- **Security:** Device-bound blob re-authentication now fails loudly when the identity key does not match. (a940c08)
- **Düzeltildi:** Kullanıcı popout'u React #185 ve kararsız Zustand selector nedeniyle tüm uygulamayı çökertebiliyordu. Siyah ekran yolu kapatıldı. (4f89786)
- **Fixed:** A user popout could crash the whole application through React #185 and an unstable Zustand selector, producing a black screen. (4f89786)
- **Düzeltildi / Güvenlik:** KT uyarı zinciri ayrıştırıldı. Inclusion hataları artık fork bandı üretmiyor. Tek bir doğrulanamayan anahtar tüm bootstrap'ı düşürmüyor, kullanıcılar isimli listede gösteriliyor. Inclusion proof'ları istemcide lokal hesaplanıyor ve 30/dk sunucu limitine temas etmiyor. (61b1cc9, b6d48c0, d835581)
- **Fixed / Security:** The KT warning chain now distinguishes inclusion failures from fork evidence. One unverifiable key no longer invalidates every bootstrap key, affected users are listed by name, and inclusion proofs are computed locally without touching the 30-per-minute server limit. (61b1cc9, b6d48c0, d835581)
- **Eklendi:** `tools/kt-bootstrap-diagnose.mjs`, head şeması, zincir sürekliliği, Merkle kökü ve kullanıcı bazlı inclusion kanıtlarını oturumla inceleyen teşhis aracı.
- **Added:** `tools/kt-bootstrap-diagnose.mjs`, an authenticated KT diagnostic tool for head schema, chain continuity, Merkle root and per-user inclusion proofs.
- **Prod operasyonu:** Kayıt rate limiti test ve büyüme çalışmaları için saatlik 3'ten 20'ye çıkarıldı.
- **Production operations:** Registration rate limiting was raised from 3 to 20 per hour for testing and growth work.

## [v1.7.0] — 2026-12-25

- Linked cihazlar kalıcı şifreli kimlik blob'u taşır. Cihaz iptali oturumları ve canlı bağlantıları hemen kapatır.
- Linked devices now carry a persistent encrypted identity blob. Device revocation closes sessions and live connections immediately.
- QR device linking now works asynchronously with primary approval and mandatory SAS comparison.
- Added host-level disk encryption deployment guidance for database and backups. SQLCipher remains optional.
- Added traffic-metadata minimization defaults: ciphertext size buckets, 60-second presence coalescing, typing debounce, fixed noise buckets, and optional message-delay profiles.
- v5 participant MAC verification replaces new-message Ed25519 sender proof after cutover, preserving deniability while retaining v4 history, voice attest and safety-number Ed25519.
- Added post-quantum epoch setup with ML-KEM-768 hybrid key agreement alongside classical DH.
- Added RFC 6962 Merkle key transparency with inclusion/consistency proofs and CI-signed checkpoints.
- Added encrypted client-side `.pgvbackup` archives for identity, device secrets and wrapped keys, with same-server and fresh-register restore flows.

## [v1.6.0] — 2026-12-22

- Kayıtlı tercih yoksa kamera 1080p30, ekran paylaşımı 1080p60 hedefler. VP9 hareket ipucu ve kamera yeniden açıldığında kalite seçimi korunur.
- LiveKit ve API için tek çekirdek sınırlaması kaldırıldı.

- Sesli mesaj kaydı, dalga biçimi ve göndermeden önce dinleme eklendi.
- Ataç menüsüne çevrimdışı GIF, çıkartma ve özel emoji arşivi eklendi.
- Görüşme ayarlarına cihazda çalışan kamera bulanıklaştırma, paket kaybı, jitter ve alım hızı eklendi.

## [v1.5.2] — 2026-12-21

- Görüşmede sohbet alanı küçültüldüğünde konuşma göstergesinin ve paylaşım kontrollerinin görüntünün üstünde boşlukta kalması düzeltildi.

## [v1.5.1] — 2026-12-21

- Küçük görüşme penceresi mesaj alanına göre yerleşir. Kenarlara tutturma, sürükleyerek boyutlandırma, tek tıkla dönüş ve çift tıkla tam ekran eklendi.
- İzlenen ekran paylaşımı konuşan kişi değişince görünür kalır. Ayrı pencereden ana görüşmeye dönüş düzeltildi.

## [v1.5.0] — 2026-12-21

- Okyanus varsayılan tema oldu. Kayıtlı tercihler korunur. Yenilikler penceresinden tema seçilebilir.
- İki kişilik görüşmelerde odaklanan görüntünün yanına yüzen önizleme, doldur ve tam ekran seçenekleri eklendi.

## [v1.4.0] — 2026-12-21

- Ortak mesaj sabitleme, yerel favoriler, alt sohbetler ve ayrı yanıt taslakları eklendi. Sunucu şeması 25’e yükseldi.
- Bildirim merkezi, özel arkadaş adları ve özelleştirilebilir kısayollar eklendi.
- Görüşmelere kişi başına bağlantı kalitesi ve OBS projektör penceresini sessiz paylaşma seçeneği eklendi.

## [v1.3.0] — 2026-12-21

- Görüşmelerde boyutlandırılabilir sohbet, kamera önizlemesi, mikrofon testi ve kişi başına ses kontrolü eklendi.
- Mesaj taslakları, okunmamış sayacı, hızlı geçiş, görsel galeri ve klavye menüleri eklendi.
- 19 bildirim sesi yenilendi. Üç tema ve isteğe bağlı profil alanları eklendi.
- Profil alanları sunucuda şifresiz tutulur. Yeni tablo şema sürümü 24 ile otomatik oluşturulur.
- README görselleri ve “Nasıl çalışır?” anlatımı güncellendi.

## [v1.2.9] — 2026-12-21

- Kulaklık susturma ve yenilenen arama kontrolleri eklendi.
- Arkadaşlar, sohbet, topluluk yönetimi, ayarlar ve giriş ekranları mobil ve masaüstü için düzenlendi.
- Klavye odağı, iç içe pencereler ve dar ekranlarda taşma sorunları düzeltildi.

## [v1.2.8] — 2026-12-21

### Eklenen

- **Canlı yayın önizlemesi**: izlenmeyen yayın artık yayıncının döşemesinin
  üstüne "CANLI — İZLE" rozeti basmıyor; ekranın sağ üstünde ayrı bir küçük
  pencere açılıyor — üstünde "İZLE", altında yayın görüntüsünün bulanık canlı
  önizlemesi ve yayıncının adı. Tık: yayın büyür; "izlemeyi bırak" ile pencere
  geri gelir. (Odak / yan yana düzende izlenmeyen yayın zaten altta küçük
  göründüğünden orada ayrı pencere açılmaz.) Bulanık önizleme gerçek canlı
  görüntü: izlenmeyen yayın için artık düşük çözünürlüklü video akışı geliyor
- **Yayın izleyicileri**: yayın üstünde göz ikonu + kaç kişi izliyor; tıklayınca
  kimlerin izlediği listesi (kendin "sen" olarak işaretli). Yayıncı kendi
  yayınında, izleyiciler izledikleri yayında ve ayrı yayın penceresinde görür.
  Sayı izleyen herkesi içerir. DM aramalarında da çalışır (sunucu artık DM
  aramasında da `stream_watch` sinyalini aramanın iki tarafına iletiyor; yeni
  aramada bayat izleyici durumu kapanır)

### Değişen

- **Oda düzeni ekranı dolduruyor**: odaklanılmamış görünümde döşemeler artık
  eldeki alana olabildiğince büyük yerleştiriliyor — 3 kişi tek sıra minik
  kutular yerine 2×2, 5–6 kişi 2×3, pencere/sohbet paneli değişince kendiliğinden
  yeniden diziliyor. Önceden geniş ekranda ekranın çoğu boş kalıyordu ve büyük
  görmek için bir döşemeye tıklamak gerekiyordu. İki kişide geniş sahnede yan
  yana, orta genişlikte (ses odası) üst/alt bantları dolduran alt alta dizilim

### Düzeltilen

- **Kamerası kapalı birinin döşemesine tıklamak odaklanmıyordu**: odak bir
  anlığına kurulup hemen geri dönüyordu (hareket yok). Artık büyük alanda o
  kişinin avatarı büyüyor; tekrar tıklayınca ya da Esc ile çıkılıyor. Tek
  başınayken kendi döşenesine tıklamak da aynı sebepten çalışmıyordu
- **Yayıncı kendi büyük yayınında "paylaşımı durdur" düğmesini göremiyordu**:
  düğme odak şeridinin dışına taşıp ekran kenarında kırpılıyordu. Artık
  yayın sol üst köşesinde duruyor

## [v1.2.7] — 2026-12-20

### Eklenen

- **Discord sesleri**: biri yayınını bitirince inen kısa bir ses;
  bas-konuş (PTT) tuşuna basınca ve bırakınca kısa bir tık — Discord'daki
  stream_ended / ptt_start / ptt_stop karşılığı. Her biri Ayarlar'dan ayrı
  kapatılabilir. Başkasının mikrofonunu açıp kapatmasına ses bilinçli olarak
  eklenmedi (Discord'da yok; PTT kullanan biri her tuş basışında herkese bip
  dinletirdi)
- **Odadan ayrılma ekranı**: ses odasından ayrılınca "odaya bağlanılıyor…"
  yerine "ayrıldın" + tek tıkla geri katılma düğmesi. Eski yazı aramanın
  yeniden başladığı izlenimini veriyordu

### Düzeltilen

- **Yayın sesi kapatılmıyor ve kısılamıyordu**: uzak sesi iki ayrı oynatıcı
  çalıyordu ve biri yayın ses düğmesini/kaydırıcını yok sayıp abone olunan her
  yayını ana ses seviyesinde çalıyordu. Ses tek oynatıcıya alındı: sessize
  alma ve seviye çalışır, izlenmeyen yayın sessizdir, "izlemeyi bırak" sesi
  keser. Mikrofon da iki kez çalınıp kişi bazlı ses seviyesi bozuluyordu; o
  da düzeldi
- **Yan yana yayın düzeninde "izlemeyi bırak" ve ses kaydırıcısı yoktu** —
  odak düzenindekiyle aynı kontrol şeridi eklendi
- **Yankı**: ekran paylaşımında karşı taraf yayından kendi sesini geri
  duyuyordu. Linux'ta yayın sesi, varsayılan çıkışı izleyen sanal
  mikrofondan geliyor ve bu kaynak uygulamanın kendi çaldığı arama sesini de
  alıyordu. Çekimde yankı engelleme açıldı: uygulamanın kendi sesi çıkarılır,
  oyun/müzik gibi diğer programların sesi geçer, stereo korunur. (Windows'taki
  Electron loopback yolu denenmedi.) Go Live diyaloğundaki "katılımcıların
  sesi de geri gider" uyarısı buna göre güncellendi
- **Arama ve ses odası geçişleri**:
  - ses kanalı sayfası açıkken gelen aramayı kabul edince oda otomatik geri
    bağlanıp aramayı öldürüyordu (arayan boş odada kalıyordu)
  - DM araması sırasında ses kanalına tıklamak "vazgeç"e basılsa bile aramayı
    düşürüyordu — onay artık sayfaya geçmeden önce soruluyor
  - "aramayı bitir ve katıl" deyince karşı taraf "görüşme sürüyor" ekranında
    asılı kalıyordu
  - aramayı kabul edince doğrudan arama ekranına geçiliyor
- **Kamera meşgul mesajı**: kamera başka bir programda açıkken (sanal
  kameralar aynı anda tek programda açılır) artık neden söyleniyor
- **Etiket**: kontrol çubuğundaki hoparlör düğmesi "yayın sesini kapat" değil
  "tüm gelen sesi kapat" yazıyor

## [v1.2.6] — 2026-12-19

### Düzeltilen

- **Linux'ta yayın sesi**: Chromium tabanlı tarayıcılar (Chrome/Brave/Edge)
  ekran paylaşımında ses track'i üretmiyor ve PulseAudio "Monitor"
  girişlerini de bilerek listelemiyor — mevcut Monitor fallback'i bu yüzden
  hiç devreye girmiyordu, kullanıcıya Linux'ta işe yaramayan "kutuyu
  işaretle" uyarısı gidiyordu. Sistem sesi artık postacim masaüstü
  uygulamasının (v0.7.0) yüklediği sanal mikrofondan yakalanıyor
  (Discord'un Linux istemcisiyle aynı yol). Go Live diyaloğu ve başarısızlık
  bildirimi Linux'ta gerçek durumu söylüyor: tarayıcıda yalnız sekme sesi,
  ekran/pencere sesi için masaüstü uygulaması

## [v1.2.5] — 2026-12-19

### Eklenen

- **Yayın izleyici sayısı**: CANLI rozetinin yanında göz ikonu + kaç kişi
  izliyor (StreamWindow başlığında da). Yeni `stream_watch` WS olayı —
  voice-presence desenine ayna; sunucu yalnız metadata taşır, izleyici
  odadan düşünce sayaç anında güncellenir (hard disconnect dahil).
  Topluluk ses odalarında; DM aramalarında bilinçli olarak yok
  (kitle doğrulaması voice-presence'a bağlı)
- **Yayın başlangıç sesi**: odada olduğun biri ekran paylaşımını
  başlatınca kısa jingle (kendi paylaşımın hariç; odada zaten canlı yayın
  varsa çalmaz). Ayarlardan kapatılabilir + Dinle ile önizlenir

## [v1.2.4] — 2026-12-19

### Düzeltilen

- **Gürültü engelleme açıkken mikrofon açılmıyordu** (yalnız
  "önce mikrofon, sonra gürültü" sırası çalışıyordu): livekit-client'in
  `audioCaptureDefaults.processor` yolu, track publish'ten önce
  audioContext'süz processor takmaya çalışıp düşüyordu. Oda-options yolu
  kaldırıldı; filtre artık tek noktadan, track yayına çıktıktan sonra
  uygulanıyor (oda girişi, mikrofon düğmesi, cihaz değişimi dahil)

## [v1.2.3] — 2026-12-19

### Düzeltilen

- **Aramadayken gezinme**: köşe penceresi artık LiveKit bağlantısının
  anlık düşüşlerinde de kalıyor (yalnız `room` değil `callState`'e de
  bakıyor — arama 'kaybolmuş' görünmüyordu). Canlı DM araması sürerken
  ses odasına tıklamak artık aramayı SESSİZCE öldürmüyor: 'aramayı
  bitir?' onayı soruluyor, kabul edilince toast ile katılım bildiriliyor

## [v1.2.2] — 2026-12-19

### Düzeltilen

- **Aramadaki yan sohbet paneline tıklanamıyordu**: çağrı kontrol
  dock'u (z-20, yarı saydam) tüm genişliğe yayılıp panelin composer'ını
  örtüyordu. Dock artık video sütunuyla sınırlı; mobilde sohbet açıkken
  dock gizli (Discord mobile mantığı), başlıktan kapatılabilir

## [v1.2.1] — 2026-12-18

### Eklenen

- **Ek saklama politikası + kotalar**: şifreli ekler için depolama büyümesi
  ve disk doldurma saldırısı koruması. Üç env: `PGV_ATTACHMENT_RETENTION_DAYS`
  (default 30; 0 = süresiz) — süre dolan blob saatlik janitorla silinir,
  mesaj zarfı DOKUNULMAZ (tombstone yok; istemci 404'te "ek süresi doldu"
  gösterir); `PGV_USER_ATTACHMENT_QUOTA_MB` (default 200; 0 = sınırsız) —
  kullanıcı başına saklanan toplam bayt, `SELECT SUM(size)` üzerinden kayar
  pencere (retention eskiyi sildikçe yer açılır); `PGV_TOTAL_ATTACHMENT_QUOTA_MB`
  (default 2048; 0 = sınırsız) — sunucu geneli tavan. Kota denetimi
  `assertAttachmentAllowed` ile üç mesaj yolunda (ch/dm/gdm) insert'ten önce,
  transaction dışında: aşan yükleme 413 (`ek kotası doldu…` /
  `sunucu ek deposu dolu`) ve mesaj satırı da açılmaz. Schema v23:
  `idx_attachments_sender` + `idx_attachments_created` (SUM ve süpürme
  taramaları için). Bootstrap'a `attachment_retention_days` eklendi; dosya
  kartında kalan gün göstergesi ("kalan {n}g", retention 0'da gizli) ve
  süre dolumu görünümü (GET 404 da aynı görünüme düşer). Test süpürme aralığı
  `PGV_ATTACHMENT_SWEEP_MS` env'i ile kısaltılabilir. 5 dil + README/PRIVACY
  belgelendirmesi.

## [v1.2.0] — 2026-12-18

Büyük sürüm: sohbet arama, markdown, mesaj düzenleme, şifreli dosya
paylaşımı, PTT, kanal yönetimi, emoji SAS + doğrulanmış-durum güven
paketi, blok/rapor, emoji seçici + @ tamamlama, erişilebilirlik ve
tasarım-sözleşmesi onarımları, auth/DM yeniden kompozisyonu.

### Eklenen

- **Engelleme (blok) + raporlama**: kullanıcı engelleme ve raporlama.
  Sunucu: schema v22 `user_blocks(user_id, blocked_id)` + `reports(id,
  reporter_id, reported_id, reason, created_at)` tabloları; rota
  `POST/DELETE /users/:id/block`, `GET /users/me/blocks`, `POST
  /users/:id/report` (rate limit'li). Blok tek yönlü kayıt, çift yönlü
  denetim: engelli çift arasında arkadaşlık isteği gönderilemez (blok anında
  bekleyen istekler otomatik silinir, mevcut arkadaşlık düşer), DM
  açılamaz, açık DM'e iki yön de mesaj yazamaz (geçmiş okunur kalır; DM
  arama jetonu arkadaşlık düştüğü için kendiliğinden kapanır). gDM üyeliği
  ve topluluk mesajları bilinçli olarak etkilenmez — engelli kişi yalnız
  YENİ gDM kurulumuna/eklenmesine reddedilir; topluluk kapsamı ban/kick
  araçlarına aittir. Rapor yalnız metadata taşır (kim, kimi, sabit
  'spam'|'harassment'|'impersonation'|'other' enum'u, zaman) — serbest
  metin yoktur, mesaj içeriği E2EE olduğundan sunucuya zaten hiç gitmez.
  İstemci: UserCard ve arkadaş satırında "engelle" (ConfirmDialog —
  kapsamı açıkça listeler) + "rapor et" (neden seçici mini modal);
  engellinin DM'i açıksa başlıkta kırmızı bant + composer pasif kilit
  barı; DM yan listesinde soluk satır + engel rozeti; Ayarlar → Güvenlik
  altında engellenenler listesi (kaldır düğmesiyle). 5 dil.
- **Şifreli dosya/resim paylaşımı (kanal + DM + grup DM)**: Composer'da ataç
  (Paperclip) düğmesi ile dosya seçilir — aşama çipi (isim + boyut + kaldır),
  8MB üstü istemcide reddedilir (toast). Gönderim tek multipart POST: parça 1
  mevcut şifreli mesaj alanları, parça 2 ham şifreli bayt. Kripto modeli:
  istemci dosya için rastgele 32B anahtar üretir, blob'u XChaCha20-Poly1305
  ile AAD=`file:<uuid>` altında şifreler; anahtar + meta (id/ad/mime/boyut)
  mesaj gövdesinin İÇİNDE mevcut send() şifreleme yoluyla (AAD/imza/ratchet
  aynen) taşınır — gövde `\u0000pgvfile:` marker'ı ile başlar. Erişim kontrolü
  mesajla birebir (kanal üyesi = dosyayı okuyabilir); rekey semantiği mesaj
  semantiğidir, yeni anahtar dağıtım makinesi yok. Sunucu `attachments`
  tablosu açar (schema v21; id=istemci uuid, scope, channel_id, message_id,
  sender_id, size, data BLOB) — içerik görünmez, yalnız boyut taşınır, `data`
  loglanmaz. Boyut tavanı `PGV_MAX_ATTACHMENT_MB` (default 8; aşarsa 413).
  GET `/<scope>/attachments/:id` üyelik denetimiyle ham baytı döner (mesaj
  route'larındakiyle aynı kural); "herkes için sil" yolunda blob kaskadla
  düşer. Mesaj satırında dosya kartı: resimse çözülüp inline önizleme
  (`max-h-80 rounded`, tıkla tam boy; object URL mount'ta kurulur, unmount'ta
  revoke), diğerleri isim + boyut + indir düğmesi (`a[download]`). Bu
  mesajlarda "düzenle" ve "kopyala" gizli; sil normal çalışır; yanıt/alıntı
  çipi dosya adını gösterir. 5 dil.
- **Mesaj düzenleme (kanal + DM + grup DM)**: gönderen kendi mesajını sağ
  tık menüsünden "Düzenle" ile yeniden yazar — Composer edit moduna geçer
  (mevcut gövde preload, üstte "mesajı düzenliyorsun" çubuğu, Escape/çarpı
  iptal), satırda saat yanında ince "(düzenlendi)" göstergesi (üzerinde
  tarih) belirir; düzenlenmiş gövde markdown renderer'ından yeniden geçer.
  Sunucu `PATCH /messages/:scope/:channelId/:messageId`: yalnızca gönderen
  (staff/grup kurucusu bile edinemez), silinmiş mesaj 400, rotasyon sonrası
  bayat epoch 409; yeni ciphertext + yeni Ed25519 imzası aynı satırı
  değiştirir (AAD bağlamı — kanal, epoch, ratchet index, DH başlık, taze
  clientId — yeniden kurulur, gönderen atfı korunur), `edited_at` damgası
  düşer (schema v20), özgün gönderim saati ve yanıt hedefi olduğu gibi
  kalır. WS `message:edited` tam satrı yayınlar — herkesin tarafında anında,
  E2EE olduğundan içerik yalnız alıcının cihazında çözülür. 5 dil

- **Kanal düzenle + kanal sil**: staff (sahip/admin) kanal satırında
  hover/odak ile kalem (satır içi yeniden adlandırma — Enter kaydet,
  Escape/odak kaybı iptal) ve çöp (ConfirmDialog'li silme) eylemleri.
  Sunucu `PATCH/DELETE /channels/:id`: ad 1–64 karakter; son METİN kanalı
  silinemez (topluluk yazısız kalmasın); silme mesajlar + sarılı
  anahtarlar + davet/şifre anahtar kümelerini kaskadla temizler, tepkiler
  rota katmanında düşer, silinen sesli odadakiler LiveKit'ten tahliye
  edilir. WS `channel:renamed`/`channel:deleted` ile herkesin tarafında
  anında; aktif kanal silinirse ilk yazı odasına, silinen sesli
  odadaysan aramadan düşülür. 5 dil
- **Sohbet içi mesaj arama (E2EE — istemci taraflı)**: kanal ve DM
  başlıklarında yeni arama düğmesi. Panel, bu cihazda çözülmüş
  mesajları canlı tarar (nick + mono saat + eşleşme vurgulu alıntı
  satırları; sonuç tıklayınca mesaja kaydırır). Sunucu metin
  göremediğinden arama tamamen istemcidedir; "tüm geçmişi tara"
  sayfaları sırayla indirip çözer ve sonuçları her sayfa sonrası
  güncelleyerek sunucunun hiçbir zaman yapamayacağı aramayı mümkün
  kılar (en yeni 100 eşleşme listelenir). 5 dil
- Kopyala eylemleri artık "kopyalandı" toast'u veriyor (mesaj sağ
  tık menüsü + topluluk davet linki). `prefers-reduced-motion`
  tercihinde ping/pulse/stamp/seal-in animasyonları söner
  (vestibüler erişilebilirlik)
- **UI denetimi 2. paket (i18n + odak yönetimi)**: bileşenlere gömülü 15+
  sabit Türkçe metin 5 dile taşındı (tam ekran etiketleri, PiP pencere
  büyüt/küçült, "sen", cihaz bağlama açıklaması, hata/yedek metinleri —
  yeni `common` bölümü). Gelen arama örtüsüne Modal deseninde odak
  yönetimi: açılışta kabul düğmesine odak, Tab panelde kalır, kapanınca
  eski odağa dönüş (Escape bilinçli olarak reddetmez). Mobil gezinme
  çekmecesine Escape + odak tuzağı + `role="dialog"`. Ses kaydırıcısı
  artık yalnız hover'da değil odaklanınca da açılıyor; ekran paylaş
  düğmesinin aria-label'ı title ile aynı koşullu metne bağlandı

- **Auth yüzeyi yeniden kompozisyonu**: marka sütunu ("vagon kapısı")
  kayıt akışının her adımında kalır; blok artık ekranda merkezli
  (sola kayma bitti). Kayıt rotası göstergesi: **1 senet · 2 ifade ·
  3 damga** — delgili hat üzerinde durak çipleri (aktif kehribar,
  bitmiş pirinç). Kurtarma ifadesi kartına kopyala düğmesi + güvenlik
  uyarısı; kart köşesindeki mühür 15px'ten 34px'e ("artık mühür gibi
  okunuyor"). Footer'a gizlilik politikası bağlantısı. Yeniden giriş
  ekranında dil değiştirici. Sabit Türkçe cümleler 5 dile taşındı
- **DM ana sayfa**: boş arkadaş listesi artık merkezî kompozisyon
  (güvercin nişanı + başlık + dürüst açıklama + "arkadaş ekle" /
  "nasıl çalışır" çipleri); "ARKADAŞ EKLE" sekmelikten eylem çipine
  taşındı. DM kenar çubuğunda **dm/grup arama filtresi**

### Düzeltilen

- **UI denetimi 1. paket (erişilebilirlik + tasarım sözleşmesi)**: hover'a
  saklı eylem kümeleri (mesaj yanıtla/tepki/sil, üye at/ban/yetki, DM gizle)
  artık klavye odağıyla da açılıyor (`group-focus-within`) ve dokunmatikte
  kalıcı görünür — WCAG 2.1.1. Mobil DM aramasındaki ölü "sohbet" düğmesi:
  panel <768px'de artık tam ekran katman olarak açılıyor (başlık çubuğu
  üstte kalır). Eksik `paper-400`/`paper-200` tokenları tanımlandı (7
  dosyada 25 sessiz renk kaybını kapatar) + DESIGN.md güncellendi.
  `text-red-400` → `stamp-400`; CANLI izle rozeti ve bekleyen-istek sayacı
  damga kırmızısından lamba ailesine çekildi ("damga yalnız tehlike"
  sözleşmesi). Giriş/Composer hata satırlarına `role="alert"`. "daha eski
  mesajlar" düğmesi istek sürerken kilitlenip "yükleniyor…" gösterir.
  Anahtar yenileme, DM arama başlatma ve tepki/silme hataları artık
  sessizce yutulmak yerine toast ile bildirilir (5 dile çevirildi).
  MemberList eylem ikonlarına aria-label + dokunma alanı büyütüldü

### Değişen

- **Tepsidesinde bildirim sesi (Electron istemci)**: pencere tepsiye
  gizliyken yeni mesaj → zil + OS bildirimi, tıklayınca pencere açılır
  (Discord mantığı). main tarafı okunmamış sayacı izleyip zili çalar
  (paplay → shell.beep yedeği); tepsi menüsündeki "Bildirim sesi
  (tepside)" anahtarıyla kapatılır. Web tarafında gizli+Electron
  durumunda renderer chime'ı atlanır — çift zil olmasın; tarayıcı
  davranışı değişmez
- **F5'te oturum düşmüyor**: yenilemede artık şifre sorulmaz — kimlik
  anahtarları sekme-içi önbellekte (sessionStorage) tutulur; F5'i yaşar,
  sekme kapanınca ölür, diske sekme ömrü ötesinde yazılmaz (KEK diskte
  hâlâ hiç tutulmaz). Yeni sekmede hâlâ şifre/passkey sorulur; cihaz
  kilidi (passkey) kurulduysa oradaki akış önce çalışır

### Eklenen

- **Aktiflik (presence)**: kim bağlı, kim değil — arkadaş listesinde ve
  topluluk üye listesinde avatar köşesinde nokta + çevrimdışı sönük
  gösterim, çevrimiçiler üstte sıralanır. Sunucu yalnız zaten tuttuğu
  canlı WS bağlantı bilgisini yayınlar; kitle arkadaşlar + üyesi
  olunan topluluklarla sınırlı. Bağlantı düşmesi 2 dakikalık
  hoşgörü penceresinde toparlanırsa nokta hiç sönmez (Discord mantığı).
  **Görünmez mod** (Discord invisible): hesap ayarları > aktiflik'ten
  açılır — herkeste çevrimdışı görünürsün, başkalarının durumunu
  görmeye devam edersin; tercih sunucuda kalıcıdır
- **Gürültü engelleyici (RNNoise, tarayıcı tabanlı)**: mikrofon track'ine
  wasm AudioWorklet olarak RNNoise bağlanır — ses istemcide işlenir,
  sunucuya işlenmiş ve SFrame şifreli gider. Yalnız yayın track'i
  değişir; kendi kulağın ham mikrofonu duymaya devam eder. Çağrı
  kontrol çubuğunda ve ayarlar > medya sekmesinde açılıp kapatılabilir
  (tercih kalıcı). Gerçek Chrome'da A/B ölçüldü: gürültülü+ton girdide
  SNR +17.6 dB (gürültü tabanı 18.4 dB düştü, ton korundu). Tarayıcının
  kendi gürültü engelleyicisi çift işlemeye girmemesi için kapatılır,
  yankı engelleme (echoCancellation) korunur

- **Linux'ta ekran paylaşımı sistem sesi**: Chromium Linux'ta
  getDisplayMedia hiç ekran sesi vermezdi (yalnız Windows/ChromeOS) —
  ses istenip gelmezse çıkış aygıtının PulseAudio/PipeWire "Monitor"
  girişinden sistem sesi yakalanıp ayrı ScreenShareAudio track'i olarak
  yayınlanır; izleyici tarafı aynı kaynaktan dinlediği için fark etmez.
  Pencere paylaşımı tarayıcı kısıtı yüzünden çözülemez (ses kaynağı yok);
  izleyiciye yankı riskine karşı yayın diyaloğunda uyarı güncellendi

- **Mobilde arka plan arama davranışı**: arama sürerken sessiz audio
  keepalive + MediaSession ses hattını canlı tutar (Android mikrofonu
  kesmez, Chrome otomatik PiP tetikleyebilir); mobilde sekme arka plana
  alınınca kamera açık + PiP yoksa yayın dürüstçe "kamera kapalı"na döner
  (karşı taraf donuk kare yerine temiz sinyal görür), ön plana dönünce
  otomatik geri açılır. iOS dürüst sınırı README'de belgelendi (Safari
  arka planda kamerayı hiçbir web uygulamasına akıttırmaz)

- **Giriş ekranında "Nasıl çalışır?" sayfası**: marka kolonundaki butondan
  açılan, auth gerektirmeyen tam sayfa anlatım — animasyonlu mesaj
  yolculuğu (tel üzerinde Alice'ten Bob'a kayan şifreli zarf, 5 otomatik
  adım), Argon2id bölünmesi + sealed-box anahtar dağıtımı, SFrame ses
  akışı, "kim ne görüyor" matrisi ve sunucu DB'sindeki opak satır örneği
  (5 dil; README'deki anlatımın web sürümü)
- **README "Nasıl çalışır?" bölümü**: mesajın yazıldığı andan okunduğu ana
  mermaid sequence diyagramı, anahtar dağıtımı ve SFrame ses akışı flowchart'ları,
  "kim ne görüyor" matrisi + sunucu DB'sindeki opak satır örneği (tr+en;
  diyagramlar mmdc ile render doğrulandı)

### Düzeltilen

- **Odak (spotlight) alanında birikmiş buglar**:
  - "Odaktan çık" bazen etkisiz kalıyordu — `suppressAutoFocus` bir ref'ti
    ama render sırasında okunuyordu; mutasyon render tetiklemiyordu
    (çıkış yapıldı ama kendi yayınınız yine büyük görünüyordu). State'e
    çevrildi, elle odaklanınca baskı kalkıyor
  - Odaya yeni katılımcı girince odak sıfırlanıyordu — izlenen yayın
    kendiliğinden kapanıyordu. Yeni katılan zaten odak şeridinde yerini
    alıyor, efekt kaldırıldı
  - İki kişi aynı anda yayın yapınca ikisinin sesi de (birbirine karışık)
    duyuluyordu — yorum "yalnız izlenen yayın" diyordu ama kod tüm uzak
    yayınları bağlıyordu. Odak modunda yalnız izlenen, yan yana modda
    hepsi (görüntüyle eşleşmesi için)
  - Odaklanılan kamerayı kapatan katılımcıda odak boş avatar'a kilitleniyor
    ve çıkılamıyordu — kamerası kapanınca odak bırakılıyor

- **Aramada ses bozulması (pat pat + boğuk)**: mobil keepalive için üretilen
  sessiz WAV'ta örnekler 0 bırakılmıştı — 8-bit PCM'de unsigned olduğundan
  0 = tam genlik negatif DC; "sessiz" track output miksini bastırıp arama
  sesini boğuklaştırıyor, loop döngüsünde hoparlöre pat pat basıyordu.
  Ayrıca 8 kHz yerine 48 kHz'e çekildi — düşük rate'li stream bazı ses
  yığınlarında (Bluetooth/PulseAudio) çıkış cihazının rate'ini kilitleyip
  tizleri kesiyordu. Sessizlik artık gerçek midpoint (128), rate masaüstü
  ses standardında
- **Mobilde arka planda presence düşmesi**: presence WS'i mobil OS
  tarafından kapatılınca kullanıcı ses odasında yokmuş gibi görünüyordu
  (LiveKit medya hattı ayrı olduğundan ses akmaya devam ediyordu).
  Discord gibi: sunucu WS disconnect'te presence'ı anında silmek yerine
  120 sn grace bekler — grace içinde geri bağlanılırsa presence hiç
  sarsılmaz (çoklu sekme güvenli), gelmezse gerçek ayrılma + DM aramasına
  call:ended işlenir. İstemci WS yeniden bağlanınca oda hâlâ canlıysa
  `voice_state joined`'ı yeniden duyurur

- **Yayın sesi kökeni çözüldü + sessiz yayın görünürlüğü**: iki taraflı canlı
  repro ile kanıtlandı — transport/E2EE (SFrame)/abone zinciri ScreenShareAudio
  için tamamen çalışıyor (uygulamanın birebir Room + publish seçenekleriyle
  ölçülen ses genliği duyulur seviyede); sesin gitmemesi tarayıcı capture
  katmanından: pencere paylaşımı hiçbir platformda ses vermez, Linux'ta ekran
  da vermez (yalnız sekme + "sekme sesini de paylaş" kutusu). İzleyici tarafı
  artık sessiz yayını görür: yayın plakasında ve canlı-yayın rozetinde
  "sessiz yayın" göstergesi (yayıncıya zaten toast gidiyordu); Go Live
  diyaloğu Linux'ta ekran seçili + ses açıkken önceden uyarır (5 dil)

## [v1.1.0] — 2026-10-02

### Eklenen

- **Olay bazlı bildirim sesleri (Discord paritesi)**: 15 olayın her birinin
  kendi sesi ve ayrı kapatma anahtarı (Ayarlar → Bildirimler → Sesler, Dinle
  düğmesiyle önizlemeli) — mesaj, mention, gelen arama zili, davet, arkadaşlık
  isteği, oda giriş/çıkış, mikrofon aç/kapa, yayın başlat/durdur, kamera
  aç/kapa, tüm sesi kıs/aç. Melik bildirimler MP3 (kırpılıp -18 LUFS
  normalize), kısa tık/tekrarlı desenler WebAudio sentezi — zil de WebAudio:
  klasik iki-vuruş deseni 1.6 sn'de bir (`645431d`, `b6e89cb`, `9e26644`,
  `5d0d61d`)
- **Cihaz seçimi**: mikrofon/kamera/hoparlör — arama kontrol çubuğundaki menü
  + Ayarlar → Ses ve Video; seçim kalıcı (localStorage), arama sırasında
  değişince anında uygulanır (`2f8fdf9`)
- **Arama düzeni (Discord)**: videolar tüm alanı kaplar, kontrol paneli altta
  dock; her kişi sayısında çalışan odak modu (tek tıkla tam çıkış), plakalar
  video üstünde, sohbet kalıcı yan panel, arama sabit oranlı kutuda
  (`de3119d` ve ardılları)
- **Topluluk profili**: ad değiştirme + profil fotoğrafı (PATCH
  /communities/:id, avatar yalnız üyelere) — düz metadata, E2EE dokunmaz;
  üye listesinden sağ tıkla arkadaş isteği (`0bb48c4`)
- **Onaylı üye ekleme**: "üye ekle" hedefe WS davet penceresi açar — üyelik
  yalnız hedefin kabulüyle basılır (`803b367`)

### Düzeltilen

- Arama ortasında ayrılınca karşı taraf habersiz kalıyordu — her fazda
  `call:cancel` bildirimi (`198cf8e`)
- Odak kameradayken yayın sesi hiç bağlanmıyordu (`0e643df`)
- Zil MP3'si çalışmıyordu — WebAudio sentezine taşındı (`b6e89cb`)
- Odak döşemesi tıklanamaz hâl almıştı: letterbox boş bantlar tıklamayı
  yutuyordu — odak yalnız görüntüden değişir (`81ebbd1`)
- Kapalı-kamera kutusu 4:3'tü, açık kamera tile'ından farklı boyutta
  görünüyordu — 16:9'a hizalandı (`f22a71e`)
- Konuşma/odak ring'i tile çerçevesi yerine tam video görüntüsüne oturdu;
  çift susturuldu ikonu kaldırıldı (`353602e`, `8473a80`)

## [v1.0.0] — 2026-09-18

> İlk stabil sürüm. 8 fazlık güvenlik yol haritası (SECURITY-ROADMAP.md)
> tamamlandı: Ed25519 imzalı mesajlar → kaybolan mesajlar → Tor rehberi →
> signed release → DH ratchet (PCS-lite) → key transparency gossip →
> çoklu cihaz → audit hazırlığı. **Sürüm tag'i sahip kararı** — kullanıcı
> tag atınca tarih doldurulur.

### Eklenen

#### Yol haritası: 7 faz + 4 sprint + paketler (tamamlandı)

- **Faz 1 — Ed25519 imzalı mesajlar**: gönderen atfı kriptografik — her mesaj
  göndericinin imza anahtarıyla imzalı, alıcı anahtar defterinden doğrular;
  imzasız mesajlara cutover sonrası red (`9294cc3`)
- **Faz 2 — kaybolan mesajlar**: composer'dan mesaj başına TTL (1 sa / 1 gün /
  1 hafta), kanal/DM başına hatırlanır; sunucu janitor tombstone + istemci
  render süresi (`3501b02`)
- **Faz 3 — Tor hidden service rehberi**: v3 onion kurulumu, https-onion
  önerisi, WebRTC medya sınırının dürüst belgelenmesi (`f0d8b43`)
- **Faz 4 — dağıtım bütünlüğü**: `v*` tag'inde web bundle SHA-256 + SRI
  manifest'i GitHub Release asset'i olarak yayınlanır; README "Doğrulama"
  bölümü ile self-host kullanıcısı sunucudan inen JS'i manifestle
  karşılaştırabilir (`2d1f8c2`)
- **Faz 5b — DH ratchet (v4), DM yolu**: per-gönderici X25519 DH zinciri —
  ephemeral public mesaj başlığında açık taşınır, adım 100 mesajda / 24
  saatte bir yenilenir; gönderici state'i sızsa bile önceki adımlar ve
  bir sonraki adımdan itibaren gelecek korunur (DM'de forward secrecy tam,
  PCS yok — dürüst sınırlar README'de). Alıcı stateless: mesaj başlığından
  zincir yeniden türetilebilir; v1/v2/v3 geçmiş aynen okunur (resarmlama
  yok). KAT vektörleri + FS/PCS-lite sızıntı simülasyonu testleri
  (`f8e8989`, `474a72f`)
- **Faz 5c — kanal/gdm v4 + DH-rekey broadcast + self-update relay**:
  kanal ve grup DM gönderimi v4 DH ratchet'e taşındı — çoklu üye scope'ta
  DH karşıtı epok anahtarından deterministik türetilen grup DH çapası
  (alıcı stateless kalır, pencere M/T DM ile aynı); üye değişimi rekey'i
  artık zincir seed'i + çapayı birlikte çevirir: atılan üye broadcast'i
  yakalasa bile gelecekteki mesajları türetemez (PCS-lite). Self-update:
  ele geçirilen cihazın yerini alan kurban Ed25519 imzalı `dh_update`
  duyurusu yayınlar — sunucu yalnız opak relay (saklamaz/yorumlamaz),
  alıcı defter anahtarıyla doğrulayıp TOFU pin'ler (`76839cd`)
- **Faz 5d — ses anahtarı DH zincirinden + self-update UI**: LiveKit SFrame
  passphrase artık ham epok anahtarı değil — `H(step_root ‖ 'voice')` türetimi
  (kanal sesi epok DH çapasının kendi üstündeki X25519'üne, DM araması iki
  tarafın statik kimlik DH'ine bağlı; j=0 sabit — DH adımları göndericiye
  özgü olduğundan grupça ortak "güncel adım" yoktur, ses anahtarı epok
  başına sabittir ve rekey ile döner; eski v1/v2/v3 epoklar eski türetimde
  kalır). Self-update Ayarlar → Güvenlik'e taşındı: tek tıkla yeni DH
  kimliği tüm DM/gdm/kanal bağlamlarına imzalı duyuruyla yayınlanır;
  imza doğrulamasını geçemeyen `dh_update` duyurusu kırmızı güvenlik
  bandı tetikler (çöp frame sessiz reddeilir). KAT vektörleri: çapa/DM
  türetimi, iki tarafın aynı anahtarı, epok ayrımı, alan ayrımı;
  relay→ingest uçtan uca negatifleri
- **Faz 6 — key transparency gossip (anti-forking, gözlemsel)**: WS
  `keylog_head` frame'i — her istemci doğrulanmış anahtar defteri
  head'ini 5dk'da bir (JIT: `syncKeyLog` başarılı olunca anında) üyesi
  olduğu topluluklara yayınlar; sunucu opak relay (saklama/yorum yok,
  sığ sınır: id 32-bit pozitif, hash 64 hex, communities ≤64 string);
  alıcı 4 durum makinesi (eşleşme / ileri / aynı-id-farklı-hash /
  biz-önde-uyuşmazlık) → son ikisi `keylogForkWarning` kırmızı bant
  tetikler (zincir bozulmasından ayrı alan — farklı eylem önerisi:
  bant dışı damga karşılaştırması). **Dürüst sınır:** gözlemsel —
  tam CONIKS/Keybase MAP kanıt ağacı kapsam dışı; tek online istemci
  hiçbir çelişki yakalayamaz, çevrimdışı çatışma çözümü hâlâ bant
  dışı damga karşılaştırmasıdır. Spec: `docs/faz6-keygossip-design.md`.
  Testler: 12 birim (reducer + hardening) + 7 server (relay invariant
  + sığ sınır + plaintext invariant) — 255 → 274
- **Faz 7 — çoklu cihaz (per-cihaz X25519 + Ed25519)**: her cihaz
  bağımsız keypair (kimlik blob'u v3 = X25519 priv + Ed25519 priv + 16B
  device_id); kullanıcı kimliği = `users` + `users_devices` (v17) — primary
  kayıt anında, linked cihazlar primary tarafından onaylanır. Sunucu
  private key/identity blob saklamaz; yalnız public key + cihaz adı + linking
  durumu. Cihaz iptali = rekey zorunlu: iptal edilen cihaz yeni mesajları
  açamaz (eski private yeni DH çıktısını üretemez), eski mesajlar eski
  anahtarla okunur. Per-cihaz DH step namespace: aynı kullanıcının farklı
  cihazları farklı adım sayacı tutar, farklı ephemeral, farklı DH pub
  başlığı (alıcı için ayrı gönderici sayılır — F5 per-sender modelinin
  doğal uzantısı). Per-cihaz fingerprint: `fingerprintPair` aynı mantık;
  primary ve linked cihazlar farklı sayılar üretir. Linking akışı WS
  tabanlı (MVP): joinee `/devices/link/start` (ephemeral pub) → server
  link_token + primary'a `device:link_request` WS push → primary onay
  (`/devices/link/approve` + Ed25519 imzalı approval) → joinee
  `device:link_approved` event'i alır → `/devices/link/finish` ile kimlik
  yazımı. **Dürüst sınırlar:** linking sırasında iki cihaz online olmalı
  (async QR/off-band linking roadmap'te); primary cihazın tam kaybı
  hesap erişimini kilitler (kurtarma ifadesi tek çıkış); MLS değil
  (Faz 5 + 6 kararı korundu). v1/v2 blob'lu eski hesaplar `deviceId = null`
  → primary alias (geriye uyumluluk). Testler: 4 v3 blob + 3 per-cihaz DH
  step + 12 server (link/revoke flow, primary iptal reddi, token tek
  kullanımlık, başka user cihazı 404) — 274 → 293. Spec:
  `docs/faz7-multidevice-design.md`.

#### Faz 8 — Audit hazırlığı (bu sürüm)

- **README tehdit modeli sıfırdan**: 6 roadmap boşluğu (Faz 1–7)
  KAPATILDI/KISMEN/AYNI/GELECEK etiketiyle yeniden sınıflandı;
  kalan sınırlar (metadata, sansür/sıralama, rate-limit anonimleştirme,
  ses atfı, WebRTC Tor, MLS-formel yok, key transparency gözlemsel,
  SQLCipher at-rest) dürüstçe listelendi.
- **docs/SECURITY-REVIEW.md**: dış auditör için tek-giriş paketi —
  kapsam + tehdit modeli + mimari + kripto spesifikasyonu + test
  envanteri (293 test, 31 dosya) + bilinen sınırlar + P0/P1/P2 audit
  tavsiyeleri + iletişim (GitHub private advisory).
- **docs/AUDIT-FUNDING.md**: dış audit/fon kaynak haritası — OTF Red
  Team Lab (tercih, FOSS kapsamı), Cure53, NCC Group, Trail of Bits,
  Radically Open Security + Open Collective / GitHub Sponsors / NLnet /
  EU NGI Zero + Signal/Matrix/MLS RFC 9420/CONIKS referansları + v1.0.0
  sonrası 5 adımlı süreç önerisi.

#### Kullanıcı Arayüzü & Arama Deneyimi (Discord paritesi)

- **Aktif konuşmacı parlaması**: konuşan katılımcının video veya avatar kutusu çevresinde yeşil parlama (`border-emerald-500 ring-2`)
- **Arama kontrolleri ve ses yönetimi**: arama başlığı ve kontrollerine tam ekran desteği; gelen ses için %0-100 seviye kaydırıcısı ve tek tıkla sağırlaştırma (`toggleDeafen`)
- **Arama içi yan sohbet (Split-view)**: arama açıkken sağ panelde `DmChat` açılabilir, görüşmeden ayrılmadan yazışma imkânı
- **Odak / Izgara sahne geçişi**: herhangi bir katılımcıya tıklayarak anında odaklama, alt şeritten kesintisiz geçiş ve `LayoutGrid` butonuyla ızgaraya dönüş
- **Sol rayda mesajlaşılan DM'ler (ServerRail)**: önceden konuşulmuş kişiler en soldaki rayda avatarları, aktif çentikleri ve okunmamış rozetleriyle gösterilir; arama sırasında sayfa geçişinde arama otomatik PiP'e alınarak hayalet arama engellenir
- **Mute rozeti & mikrofon başlangıcı**: mikrofon kapalıyken tile sağ altında kırmızı `MicOff` rozeti; arama başlatıldığında mikrofon varsayılan açık gelir
- **Sunucu ses odalarında küçük ekran (PiP)**: ses odası görünümü köşeye küçültülerek sohbet gezintisi sürdürülür; Discord tarzı kenardan boyutlandırma (`069720b`)
- **Arama ping göstergesi**: kontrol çubuğunda LiveKit signal RTT — <80 ms yeşil, <200 ms sarı, üzeri kırmızı (Discord benzeri)
- **Gelen arama zili**: çağrı gelince çalar; kabul/red/iptal döngüyü keser (Ayarlar → bildirim sesi kapalıysa çalmaz)
- **Onaylı üye ekleme**: "üye ekle" artık hedefe WS daveti yollar — üyelik yalnız hedefin kabulüyle basılır (eskiden onaysız ekleniyordu)

### Düzeltilen (canlıdan gelen hotfixler)

- **Faz 1 sync race** (`a9f95aa`): `getSignKeys` haritası keytransparency sync'i bitmeden boştu — gönderen kendi imza public key'ini sync beklemeksizin RAM'den çözüyor (`resolveSignKeys` self kısayolu); "bu zarf açılamadı" kendi mesajlarında
- **Faz 5b DM çapası** (`534837c`): DM v4'ünde gönderen/alıcı farklı DH türetimi yapıyordu (gönderen peer kimliğine, alıcı kendi kimliğine) — sıralı çiftten deterministik çapa her iki tarafı eşitledi. Çapa düzeltmesinden önceki v4 DM'leri okunamaz (bilinçli kesme, README'de)
- **5b hotfix v2** (`26716f0`): okuma yolu çifti `[ben, sender]` hesaplıyordu — kendi mesajda `[ben, ben]` çıkıp gönderim çapasından ayrışıyordu; `dmAnchorIds` tek kaynağı okuma/gönderimi bağlıyor (sender_id yerine DM üyeliği)
- **decryptText perf** (`d109168`): her v4 mesajı açılmadan önce legacy openAll taraması (v1 + 10k v2, v3'te ikinci kez ≈ 20k gereksiz op) koşuyordu; v4 yolu en öne alındı — sohbet ilk açılışındaki saniyelerce süren UI donması giderildi
- **dhAnchor önbelleği + lazy public key** (`ab293b2`): her mesaj açılışında tekrarlanan DH çapa türetimi ve peer public key çözümü önbelleğe alındı — uzun geçmiş açılış donması giderildi
- **Geçmiş çözümleme perf** (`691b735`): çözümleme-failure kalıcı önbellek + partili çözümleme — uzun sohbet geçmişinde UI donması giderildi
- **useSafeIsSpeaking** (`cbadc38`): katılımcısız bağlamda konuşmacı tespiti hook'unun runtime hatası vermesi giderildi
- **Ses odası bağlantı kavgası** (`25e1343`, `2d64edf`, `d284baf`): sesli odaya girince aramanın 3 kez düşüp toparlanması — sidebar'ın explicit join'i ile VoiceRoom auto-join effect'i paralel koşuyor, iki bağlantı aynı LiveKit identity'si için kavga ediyor, sunucu kaybedene `DUPLICATE_IDENTITY` leave'i yolluyor; kaybeden room ping-timeout'a düşüp auto-reconnect ile geri geliyordu. Join'ler serialize edildi (`inflightJoin` kilidi) + `joinSeq` nesil sayacıyla son tık kazanır; disconnect handler'ının connect sırasında TDZ'den patlaması (`Cannot access 'o' before initialization` — state temizliğini öldürüyordu) düzeltildi; `peerConnectionTimeout` 15s→25s (yavaş ICE yollarında pc connection hatası). Teşhis altyapısı: LiveKit Reconnecting/Disconnected(reason) konsol telemetrisi + WS kopma close kodu rozeti (`7718f22`, `ba32c6a`)
- **Paylaşımı durdur butonu çift/yanlış yerde** : kendi yayını auto-odaklıyken şerit yayını tekrar edip iki "paylaşımı durdur" basıyordu; kendi kamerası odaklıyken de aynı buton görünüyordu — odak tespiti spotlight yerine gerçek odak anahtarından yapıldı

### Önceki sprintler (özet)

- E2EE çekirdek: XChaCha20-Poly1305 mesajlar, sealed-box anahtar dağıtımı,
  per-gönderici ratchet, mesaj padding, epok/rotation + rekey kilidi
- Kimlik: Argon2id zero-knowledge kayıt, BIP-39 kurtarma ritüeli, passkey
  cihaz kilidi, güvenlik numarası + anahtar defteri (key transparency)
- Sertleştirme: TLS/HSTS + CSP + httpOnly çerez, rate limit + login kademeli
  blok, WS auth timeout, log hijyeni
- Ürün: topluluk/kanal, roller/ban, davet linkleri + katılım şifresi,
  arkadaş/DM/grup DM, 1:1 arama, okunmadı, LiveKit SFrame E2EE ses/görüntü
- Paketler: A–D (roller/ban, davet, başvuru, katılım şifresi), E–G
  (arkadaş, DM, grup DM + 1:1 arama + okunmadı)
- Sprint 1–4: per-user limitler, TLS/HSTS/CSP, BIP-39 ritüeli, sertleştirme
  (padding + Trusted Types + log hijyeni + WS timeout + login kademeli + passkey
  + per-gönderici ratchet + anahtar defteri)
