# postacim 🕊️

[![CI](https://github.com/yucOx/postacim/actions/workflows/ci.yml/badge.svg)](https://github.com/yucOx/postacim/actions/workflows/ci.yml)
[![AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)

Türkçe · **[English](README.md)**

Kendi sunucunda çalıştırabileceğin, mesajları, sesi, görüntüyü ve ekran paylaşımını uçtan uca şifreleyen, reddedilebilirlik, post-quantum anahtar anlaşması, şifreli cihaz oturumları ve anahtar şeffaflığı için somut Signal-parite güvenlik katmanları sunan sohbet uygulaması. Yazılı ve sesli kanalları olan topluluklar kurabilir, bire bir veya grup sohbeti başlatabilirsin. Kayıt için takma ad ve parola yeterli. 12 kurtarma kelimesini çevrimdışı sakla.

## Dokümantasyon

| Alan | Kaynaklar |
|---|---|
| **Anla** | [Teknik rehber](docs/guide.tr.md) · [Protokol tasarımları](docs/faz5-v5-design.md), [anahtar şeffaflığı](docs/key-transparency-design.md), [yedek](docs/backup-design.md), [çoklu cihaz](docs/faz7-multidevice-design.md), [DH ratchet](docs/faz5-dh-ratchet-design.md) · [Tehdit modeli](docs/guide.tr.md#tehdit-modeli-ve-bilinen-sınırlar) |
| **Dağıt** | [VPS kurulumu](deploy/vps-fresh-install.md) · [Ağ](docs/NETWORKING.md) · [Güvenli dağıtım profili](deploy/secure-profile.tr.md) · [Disk şifreleme](deploy/disk-encryption.tr.md) |
| **Güvenliği işlet** | [Güvenlik politikası](docs/SECURITY.md) · [Olay müdahalesi](docs/INCIDENT-RESPONSE.md) · [Operatör OPSEC](docs/OPSEC-CHECKLIST.md) · [Güvenlik yol haritası](SECURITY-ROADMAP.md) |
| **Denetle** | [Güvenlik incelemesi](docs/SECURITY-REVIEW.md) · [Denetim fonlaması](docs/AUDIT-FUNDING.md) · [Sürüm geçmişi](CHANGELOG.md) |

## Sahadan dersler

- **2026-12-27:** Sealed-sender v6 yeşil unit testlerle canlıya çıktı. Gerçek istemciler saatler içinde kırıldı. Unit testler modelini doğrular, tel sözleşmesini değil. Testler açık gönderen ID'leri kullanırken üretim mühürlü zarflar gönderiyordu.
- Her masaüstü sürümünden önce gerçek Electron E2E çalışıyor. Kayıt, arkadaşlık, iki yönlü DM şifresini açma, avatar yakınlaştırma ve güvenlik bandı yok akışı **11/11** geçiyor.
- Her düzeltme önce üretim hatasını birebir yeniden üreten regression testiyle başladı, ardından kırmızıdan yeşile doğrulandı. İstisna yok.
- Anahtar verilerini tarayıcı konsoluna yazan tanılama kayıtlarını kaldırdık. CI artık web istemcisinin kriptografi, durum yönetimi ve anahtar şeffaflığı kodunda konsola yazmayı engelliyor.
- Her rate limit bir davranıştır. Dakikada 30 proof sınırı, büyük kişi listelerinin yarısını sessizce doğrulanamaz ilan etti. İstemci tam log'u zaten indirdiği için inclusion yolları artık sıfır proof isteğiyle yerelde türetiliyor.
- Tek bir kararsız selector tüm uygulamayı siyah ekrana düşürebilir. React `getSnapshot` önbellekleme kuralları üretim güvenilirliğinin parçasıdır.
- Blanket distrust kolaycılıktır. “Bu sunucudaki hiçbir anahtara güvenme” demek yerine doğrulanamayan anahtarlar isimleriyle gösteriliyor.
- Bugünün kanıtı somut: **788 test**, baştan sona doğrulanan **184 kayıtlık** anahtar defteri zinciri ve gün içinde kapanan **9 üretim düzeltmesi**.

[postacim’i aç](https://postacim.dev) · [Masaüstü istemcisi](https://github.com/yucOx/postacim-cli) · [Teknik rehber](docs/guide.tr.md) · [Sürüm geçmişi](CHANGELOG.md)

[![Atölye topluluğunda tasarım kanalı, görsel paylaşımı, yanıtlar ve tepkiler](docs/screenshots/desktop-tr.png)](docs/screenshots/desktop-tr.png)

<details>
<summary>Arkadaş listesini ve mobil sohbeti göster</summary>

<p>
  <img src="docs/screenshots/friends-tr.png" width="70%" alt="Arkadaşlar, çevrimiçi kişiler ve bekleyen istekler">
  <img src="docs/screenshots/mobile-tr.png" width="19%" alt="Telefonda görsel ve yanıt içeren kanal sohbeti">
</p>

</details>

*Ekran görüntüleri örnek hesaplarla alındı.*

[Özellikler](#özellikler) · [Güvenlik ve gizlilik](#güvenlik-ve-gizlilik) · [Yerel kurulum](#yerel-kurulum) · [Mesaj akışı](#mesaj-akışı) · [Kripto mimarisi](#kripto-mimarisi) · [Dokümantasyon](#dokümantasyon) · [Geliştirme](#geliştirme)

## Nasıl çalışır?

1. **Hesabını oluştur.** Takma ad ve parola seç. 12 kurtarma kelimeni çevrimdışı sakla.
2. **İlk sohbetini aç.** Arkadaş ekle veya bir topluluğa katıl. `Ctrl+K` veya `⌘K` ile hızlı geçişi aç. Kişiler için `@`, kanallar için `#` yaz.
3. **Mesaj gönder.** Uygulama mesajı cihazında şifreler. Sunucu şifreli içeriği iletir. Alıcı kendi cihazında açar. [Mesaj akışında](#mesaj-akışı) teknik adımları inceleyebilirsin.
4. **Görüşmeye geç.** Ses ve Video bölümünde cihazlarını dene. Görüşmede ayırıcıyı sürükleyerek sohbeti boyutlandır. Yeterli alan olduğunda ekran paylaşımı sohbeti sağa taşır.

[Animasyonlu anlatımı aç](https://postacim.dev/#/nasil-calisir)

<details>
<summary>Mesajın yolculuğundan bir kare</summary>

![Nasıl çalışır sayfası ve Alice ile Bob arasındaki mesajın ilk adımı](docs/screenshots/how-tr.png)

</details>

## Özellikler

### Topluluklar ve moderasyon

- Özel topluluklar kur, yazılı ve sesli kanallar oluştur.
- Açık davet bağlantısı paylaş, belirli bir kişiyi davet et veya katılım başvurularını değerlendir.
- Katılım parolası belirle ve kanal yönetimiyle üyelik işlemleri için yönetici ata.
- Bir üyeyi çıkardığında veya yasakladığında ilgili kanallar kilitlenir.
  Topluluk sahibi veya yönetici anahtarları yenileyince kanallar tekrar açılır.

### Sohbetler

- Boş mesaj kutusundaki mikrofona dokunup **Kaydet** ile en fazla iki dakika ses kaydet. Dinle, **Kaydı ekle** ile onayla ve gönder. Kayıt, süre ve ses dalgası şifreli ek olarak iletilir.
- Ataç menüsünden GIF, çıkartma ve emoji ara veya kendi görsellerini içe aktar. Arama yerel çalışır. Özel emoji ayrı bir görsel olarak gönderilir.
- Mesaj menüsünden herkes için mesaj sabitle, kendi favorilerine ekle veya alt sohbet aç. Alt sohbet yanıtları ana sohbette de görünür.
- Oturumdaki son 50 bildirimi incele. Arkadaşlarına özel takma ad ver ve Ayarlar’dan klavye kısayollarını değiştir.
- Sohbetler arasında geçerken taslak metni aynı pencerede bellekte tut. Sayfa yenilendiğinde veya çıkış yapıldığında taslaklar silinir.
- Okunmamış mesaj sayacından en alta dön. Görselleri ok tuşlarıyla gez ve `+` / `-` ile yakınlaştırıp uzaklaştır.
- 19 bildirim sesini dinle ve ses seviyesini ayarla.
- Profil kapağı, biyografi, durum ve aktivite isteğe bağlıdır. [Profil görünürlüğü ve saklama](PRIVACY.md) hakkında bilgi al.
- Takma adla arkadaşlık isteği gönder. Özel sohbet için iki tarafın da onayı gerekir.
- Arkadaşlarınla grup sohbeti başlat. Üye değiştiğinde grup anahtarı yenilenir.
- Mesajların bir saat, bir gün veya bir hafta sonra silinmesini seç.
  Uygulama bu tercihi her sohbet için ayrı hatırlar.
- Okunmamış mesajları kanal bazında takip et ve bildirim seslerini tek tek ayarla.

### Temalar

**Okyanus** varsayılan temadır. Kayıtlı tercihin varsa korunur. İlk girişte **Yenilikler** penceresinden veya istediğin zaman **Ayarlar → Hesap → Temayı seç** yoluyla değiştirebilirsin. Seçimin bu cihazda saklanır.

| Okyanus · turkuaz | Gece · kehribar | AMOLED · siyah |
| :---: | :---: | :---: |
| [![Okyanus](docs/screenshots/ocean-tr.png)](docs/screenshots/ocean-tr.png) | [![Gece](docs/screenshots/night-tr.png)](docs/screenshots/night-tr.png) | [![AMOLED](docs/screenshots/amoled-tr.png)](docs/screenshots/amoled-tr.png) |

### Ses, görüntü ve ekran paylaşımı

- Görüşme kontrollerinden arka plan bulanıklaştırmayı aç. Efekt desteklenen cihazlarda yerel çalışır ve arka planın tamamını gizlemeyebilir.
- **Gelen medya** bölümünden paket kaybını, akışlar arasındaki en yüksek gecikme değişimini (jitter) ve toplam alım hızını izle.
- İki kişilik görüşmede bir kişiye dokunarak görüntüyü büyüt. Küçük önizlemeye dokunarak yer değiştir, büyük görüntüye dokunarak eşit düzene dön.
- Katılımcıların bağlantı kalitesini gör. OBS sanal kamera meşgulse OBS’de pencereli projektörü aç ve sessiz ekran paylaşımı için o pencereyi seç.
- Sesli odaya katıl veya özel sohbetten arkadaşını ara.
- Izgara ve odak görünümleri arasında geçiş yap. Desteklenen tarayıcılarda resim içinde resim kullan.
- Görüşme sırasında mikrofonu, kamerayı ve desteklenen ses çıkışlarını değiştir.
- Ekranını veya bir pencereyi paylaş. Kaynak seçimi ve sistem sesi desteği tarayıcıya ve işletim sistemine bağlıdır.

### Hesap ve cihazlar

- E-posta adresi veya telefon numarası vermeden kayıt ol.
- Hesabına erişimi 12 kelimeyle geri kazan. Kurtarma kelimelerini parolandan ayrı sakla.
- Yeni cihazları ana cihazından onayla ve kayıp cihazların erişimini ayarlardan kaldır.
- Bağlı cihazlara kalıcı şifreli kimlik blob'u ve bağımsız, cihaza bağlı oturum verilir. Cihaz iptal edilince blob silinir, oturumları iptal edilir ve canlı bağlantıları hemen kapatılır.
- QR ile cihazlar asenkron bağlanabilir, iki cihazın aynı anda çevrimiçi olması gerekmez. Ana cihaz onayı ve dört emojili SAS karşılaştırması zorunludur. Kamera taraması desteklenmeyen tarayıcılarda manuel davet kodu kullanılabilir.
- WebAuthn PRF desteği olmayan tarayıcılarda bağlı oturum mevcut oturum süresince kullanılabilir, ancak cihaz sırrı sayfa yenileme için kalıcı tutulamaz.
- Cihaz parmak izlerini güvendiğin başka bir iletişim kanalı üzerinden karşılaştır.

### Güvenlik ve gizlilik

- **Kalıcı bağlı cihazlar.** Bağlı cihazlar şifreli kimlik blob'u ve bağımsız, cihaza bağlı oturum taşır. Bir cihaz iptal edilince blob'u silinir, oturumları kapanır ve canlı bağlantıları hemen kesilir.
- **Asenkron QR bağlantısı.** Cihaz, QR davetini daha sonra talep edebilir; iki cihazın aynı anda çevrimiçi olması gerekmez. Ana cihaz onayı ve zorunlu dört emojili SAS karşılaştırması aktarımı korur; kamera ve manuel kod yedek yolu vardır.
- **Mesaj reddedilebilirliği.** Yeni v5 mesajları herkese açık gönderen imzası yerine katılımcı MAC'i kullanır. Grup üyeleri mesajı doğrulayabilir, ancak ele geçirilen mesaj üçüncü tarafa senden geldiğine dair kanıt sunmaz.
- **Post-quantum epokları.** ML-KEM-768, epok kurulurken klasik DH ile birleştirilir. Bu yeni epok kurulumunu korur; geçmişteki her mesajın veya her medya karesinin post-quantum olduğu iddia edilmez.
- **Şifreli istemci yedekleri.** `.pgvbackup` kimlik materyalini, cihaz sırlarını ve sarılı anahtarları dışa aktarır. Mevcut sunucuya veya yeni sunucuda fresh-register akışına geri yüklenebilir, offline kimlik yeniden sarma desteklenir; mesaj geçmişi özellikle dışarıda bırakılır.
- **Anahtar şeffaflığı.** RFC 6962 Merkle anahtar defteri, inclusion/consistency kanıtları ve CI imzalı checkpoint değiştirilmiş anahtar geçmişini fark etmeye yardımcı olur. Sunucu ve depo tek operatördeyse checkpoint aynı güven sınırında kalır.
- **Kayıt kilidi.** İsteğe bağlı PIN, mesaj veya kimlik anahtar türetimine girmeden hassas hesap silme ve kurtarma akışlarını korur.
- **Metadata azaltımı.** Boyut bucket'ları, 60 saniyelik presence birleştirme, typing debounce, sabit noise bucket'ları ve isteğe bağlı mesaj gecikmesi gözlemlenebilir örüntüleri azaltır. Sunucunun sosyal grafiğini, zamanlamasını veya voice oda metadata'sını tamamen gizlemez.
- **Operatör hardening'i.** Host disk şifreleme rehberi, güvenli dağıtım profili, olay müdahale planı, OPSEC kontrol listesi ve güvenlik politikası güvenlik modelini tekrarlanabilir işletim adımlarına dönüştürür.

## Yerel kurulum

Linux, Git, Docker ve Compose v2 gerekir. LiveKit ana makinenin ağını kullanır ve medya portlarına dışarıdan erişilebilir. Güvendiğin bir ağda dene. İnternete açık kurulum için [VPS rehberini](deploy/vps-fresh-install.md) izle ve HTTPS yapılandır.

Yeni bir klonda yerel ayar dosyalarını hazırla ve LiveKit anahtarlarını üret.

```bash
git clone https://github.com/yucOx/postacim.git
cd postacim
cp .env.example .env
cp livekit/livekit.local.yaml.example livekit/livekit.yaml
docker run --rm livekit/livekit-server:v1.13.1 generate-keys
```

Üretilen değerleri `.env` içindeki `LIVEKIT_API_KEY` ve `LIVEKIT_SECRET` alanlarına yaz. `LIVEKIT_URL=http://localhost:8080/livekit` olarak ayarla. Gizli değerleri Git’e ekleme.

```bash
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/health
```

Beklenen yanıt `{"ok":true}`. [localhost:8080](http://localhost:8080) adresini aç. `WEB_PORT` değişirse iki adresteki portu ve `LIVEKIT_URL` değerini güncelle. `docker compose down` servisleri durdurur. Veriler varsayılan olarak `./data/` içinde kalır.

### İki tarayıcı profiliyle dene

1. İlk profilde hesap aç, topluluk ve yazılı kanal oluştur.
2. Ayrı bir profilde ikinci hesabı aç. İlk hesaptan ikinciye davet gönder.
3. Karşılıklı mesaj gönder ve iki profilden de aynı sesli odaya katıl. Yankıyı önlemek için kulaklık kullan.
4. İkinci hesabı topluluktan çıkar. Kanal anahtarlarını yenile ve yeni bir mesaj gönder.
   Çıkarılan hesap artık yeni mesajları almamalı.

Servisler açılmazsa durumlarını ve son günlük kayıtlarını kontrol et.

```bash
docker compose ps
docker compose logs --tail=80 server web livekit
```

## Mimari

| Bileşen | Teknoloji | Görevi |
|---|---|---|
| [Web istemcisi](web/) | React, TypeScript, Vite, Tailwind CSS | Anahtarları yönetir, mesajları şifreler ve sohbetleri gösterir |
| [API](server/) | Node.js, Fastify, WebSocket | Oturumları, üyelikleri, mesaj iletimini ve oda erişim belirteçlerini yönetir |
| Depolama | SQLite | Şifreli mesajları, şifrelenmiş anahtarları ve hesap üst verilerini saklar |
| [Medya](livekit/) | LiveKit, WebRTC | Şifreli ses, görüntü ve ekran yayınlarını katılımcılara iletir |
| [Web sunucusu](web/nginx.conf) | nginx | İstemciyi sunar, API, WebSocket ve LiveKit sinyalleşme trafiğini yönlendirir |

## Mesaj akışı

Ayşe kanala mesaj gönderdiğinde tarayıcısı metni WebSocket üzerinden iletmeden önce şifreler.
Can’ın tarayıcısı katılımcı MAC'ini doğrular ve mesajı cihazda çözer.

```mermaid
sequenceDiagram
    participant A as Ayşe
    participant S as Sunucu
    participant B as Can
    A->>A: Mesajı şifrele ve MAC üret
    A->>S: Şifreli mesaj, nonce, MAC ve yönlendirme bilgileri
    S->>S: Üyeliği kontrol et ve şifreli mesajı sakla
    S->>B: Şifreli mesajı ilet
    B->>B: Katılımcı MAC'ini doğrula ve mesajı çöz
```

Ses ve görüntü ayrı bir yol izler. API odaya giriş için erişim belirteci üretir.
LiveKit şifreli medya akışlarını ilgili katılımcılara iletir.
Alıcı cihazlar oynatma sırasında medya karelerini çözer.

## Protokol derinlemesine

Yukarıdaki güvenlik katmanlarının tamamı uygulanır, test edilir ve bağlantılı tasarım belgelerinde açıklanır.

**Mesaj katmanı (v5).** Gönderen başına DH ratchet, `chain = H(epoch_key ‖ sender_id)` her mesajda bir adım ilerler. Gönderen imzasının yerini katılımcı MAC'i alır:

```text
step_mac_key = BLAKE2b("postacim/msg-mac/v5" ‖ epoch_key ‖ sender_id ‖ device_id ‖ step)
MAC          = BLAKE2b(step_mac_key, version ‖ channel ‖ scope ‖ sender_id ‖
                       device_id ‖ step ‖ dh_header ‖ aad ‖ ciphertext)
```

Her alan uzunlukla ayrılır. MAC anahtarı yalnız RAM'de yaşar ve skipped-key önbelleğiyle aynı yaşam döngüsünü izler. Sıra dışı teslimat, gönderen ve adım başına 100 anahtarlı, 24 saat TTL'li önbellekle desteklenir.

**Post-quantum epokları.** Epok anahtarları X25519 ile ML-KEM-768'i alanı ayrıştırılmış çift girdili KDF ile birleştirir:

```text
epoch_key = BLAKE2b("postacim/epoch-kdf/v5", X25519_out ‖ ML-KEM768_shared ‖
                    channel_id ‖ epoch ‖ device bindings)
```

Her epok rekey'i PQ sırrını her üye cihaz için bir kez kapsüller. Coverage guard, PQ anahtarı olmayan cihazlarda DH-only yoluna düşer. Node 22 ölçümünde encaps/decaps **p95 < 0.75 ms**, paket ek yükü 16 KB'dir.

**Cihaz sağlama.** `device_secret`, `X25519(primary_priv, joinee_ephemeral)` üzerinden türetilen transfer KEK'iyle sarılır ve yalnız joinee tarafından açılır. Alanı ayrıştırılmış türetimler blob KEK'i, ayrı Ed25519 cihaz kimlik doğrulama anahtar çifti ve PQ sırrı üretir. Ana cihaz onayı, tüm sağlama zarfını bağlayan sürümlü transcript'in Ed25519 imzasıdır.

**Anahtar şeffaflığı.** RFC 6962 leaf/node özetleri kullanılır. İstemciler her bootstrap anahtarı için inclusion proof, gözlenen kökler arasında consistency proof (TOFU) ve GitHub'da bant dışında yayımlanan CI imzalı Ed25519 checkpoint doğrular. Böylece ele geçirilmiş sunucuya karşı yeni hesabın ilk bağlantısındaki MITM fark edilir.

**Şifreli yedekler.** Argon2id (19 MiB, t = 2), alanı ayrıştırılmış şifreleme ve MAC alt anahtarları türetir. Kimlik özel anahtarı arşivden türetilen anahtarla yeniden sarılır. Böylece offline fresh-register restore özgün oturum olmadan da çalışır.

Tam tasarımlar: [v5 mesaj MAC'i](docs/faz5-v5-design.md) ·
[anahtar şeffaflığı](docs/key-transparency-design.md) ·
[yedek arşivi](docs/backup-design.md) ·
[çoklu cihaz](docs/faz7-multidevice-design.md) ·
[DH ratchet](docs/faz5-dh-ratchet-design.md).

## Güvenlik SSS

**Sunucu mesajlarımı okuyabilir mi?** Hayır. Mesajlar, ekler, aramalar ve ekran paylaşımı cihazında şifrelenir; sunucu opak ciphertext taşır — yalnız kim kiminle, ne zaman ve ne kadar büyük olduğunu görür. İnvariant, her istek ve veritabanı satırını plaintext için tarayan testlerle kanıtlanır.

**Sunucu hacklenirse ne olur?** Mesaj içeriği şifreli kalır. Yeni hesapta CI imzalı key-transparency checkpoint'i bant dışı doğrulanır; ilk bağlantıda değiştirilen anahtar fail-closed düşer. Mevcut hesapta son gözlenen kökle consistency proof'lar rollback ve anahtar değişimini yakalar. Canlı oturumlar ve metadata, saldırgan atılana kadar açıktır.

**Cihazım çalınırsa?** Oturumlar cihaza bağlıdır: Ayarlar'dan cihazı iptal etmek oturumlarını ve canlı bağlantılarını anında keser, rekey zorunlu kılar. Yerel sırlar, tarayıcın WebAuthn PRF destekliyorsa cihaz kilidi altında sarmalıdır.

**Operatör kötü niyetli olursa?** Mesaj içeriği yine okunamaz. Operatör sosyal grafiği görür ve aktif oturumlara kötü niyetli JavaScript servis edebilir — web dağıtımının yapısal sınırı. Masaüstü istemci bundle'ını sabitleyerek bu yüzeyi kapatır.

**Eski mesajlar post-quantum güvenli mi?** Yeni epoch'lar ML-KEM-768'i klasik DH ile birleştirir. Bu sürüm öncesi şifrelenen geçmiş yalnız klasik kalır — geçmişi yeniden şifrelemek tasarım gereği mümkün değildir.

**Mesajı benim gönderdiğimi kanıtlayabilir misiniz?** Hayır — bilinçli olarak. Yeni mesajlar her katılımcının üretebildiği grup MAC'iyle doğrulanır; yakalanan ciphertext, gönderenin üçüncü taraf kanıtı değildir.

**Bunun kanıtı ne?** Alan-başına fault injection, seed'li bit-flip fuzzing ve RFC 6962 çapraz doğrulaması dahil 730+ test; her katman için tasarım belgesi; ve sıradaki adım bağımsız kriptografik denetim — bkz. [SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).

## Kripto mimarisi

| İşlem | Yöntem | İşlev |
|---|---|---|
| Paroladan anahtar türetme | Argon2id | Kimlik doğrulama ve anahtar şifreleme için ayrı değerler üretir |
| Cihaz kimliği | X25519 ve Ed25519 | Anahtar anlaşması ve imzalama için farklı anahtarlar kullanır |
| Kanal erişimi | Sealed box | Kanal anahtarını her yetkili üye için ayrı şifreler |
| Mesaj şifreleme | XChaCha20-Poly1305 | Şifreli içeriğin bütünlüğünü sohbet bilgisi ve anahtar sürümüyle birlikte doğrular |
| Katılımcı doğrulaması | v5 grup MAC'i; v4 geçmişi Ed25519 | MAC reddedilebilirliği korur; Ed25519 v4 geçmişi, voice attest ve safety number için kalır |
| Post-quantum epoku | ML-KEM-768 hibrit | Epok kurulumu sırasında alanı ayrıştırılmış KDF ile klasik DH'ye birleştirilir; her mesaj PQ taşımaz |
| Mesaj anahtarları | Gönderen başına ratchet ve X25519 | Sohbet ilerledikçe farklı mesaj anahtarları türetir |
| Medya şifreleme | SFrame | Ses, kamera ve ekran paylaşımı karelerini iletimden önce şifreler |
| Anahtar şeffaflığı | RFC 6962 Merkle defteri, inclusion/consistency kanıtları ve CI imzalı checkpoint | İstemci anahtar geçmişini, TOFU ilerlemesini ve bant dışı imzalı kökü doğrular; sunucu ve depo aynı işletmecideyse güven sınırı ortak kalır |
| Kayıt kilidi | Argon2id PIN doğrulayıcı | İsteğe bağlı PIN hesap silmeyi korur; hiçbir anahtar türetimine girmez; kurtarma kelimeleri sıfırlar |
| Şifreli yedek | İstemci tarafı `.pgvbackup` | Kimlik ve sarılı anahtarları dışa aktarır; fresh-register yalnız kimliği taşır, kanal geçmişini veya sunucu üyeliğini taşımaz |

**Üye ayrıldığında ne değişir?** Kalan üyeler yeni bir kanal anahtarı alır.
Yenilemeden sonra gönderilen mesajlar yeni anahtarı kullanır. Eski anahtarlar ve daha önce kaydedilmiş mesajlar geri alınamaz.

Anahtar sürümleri, mesaj boyutlarının gizlenmesi ve cihaz eşleştirme ayrıntıları için [teknik rehbere](docs/guide.tr.md#kripto-mimarisi) bak.

## Gizlilik ve güvenlik

Sunucu üyelikleri, mesaj zamanlarını ve silinme sürelerini görebilir. Ele geçirilmiş cihaz veya değiştirilmiş web istemcisi mesajları açığa çıkarabilir. Süreli mesajlar, alıcının kaydettiği kopyaları silemez.

Trafik önlemleri bu görünürlüğü azaltır, tamamen kaldırmaz. Mesaj ve ek ciphertext'i boyut bucket'ları kullanır, genel presence duyuruları 60 saniyelik pencerelerde birleştirilir, voice presence gerçek zamanlı kalır, typing göstergeleri debounce edilir ve mesaj gecikmesi 1 veya 5 saniyeye kadar isteğe bağlı profildir. Sunucu sosyal grafiği, üyelik ve rolleri, TTL kolonlarını, voice oda metadata'sını ve ayrıca tanınabilen noise endpoint'ini hâlâ görür.

### Güven sınırları

- **Web istemcisi.** Açık metni işleyen JavaScript kodunu sunucu dağıtır. Sunulan dosyaları bağımsız bir kaynaktan aldığın [sürüm manifestiyle](docs/guide.tr.md#doğrulama-js-integrity-release-manifest) karşılaştırabilirsin.
- **Anahtar geçmişi.** İstemciler kayıtları karşılaştırdığında uyuşmazlıkları fark edebilir. Sunucu bu karşılaştırmayı geciktirebilir veya engelleyebilir.
- **Ağ.** HTTPS sunucuyla bağlantıyı korur. Uçtan uca şifreleme IP adreslerini veya tüm trafik örüntülerini gizlemez.
- **Teslimat.** Sunucu içeriği çözemese bile mesajları geciktirebilir, sırasını değiştirebilir veya iletmeyebilir.

- [Gizlilik politikası](PRIVACY.md) · [Tehdit modeli](docs/guide.tr.md#tehdit-modeli-ve-bilinen-sınırlar) · [Güvenlik inceleme dosyası](docs/SECURITY-REVIEW.md)
- [Güvenlik politikası](docs/SECURITY.md) · [olay müdahale planı](docs/INCIDENT-RESPONSE.md) · [operatör OPSEC kontrol listesi](docs/OPSEC-CHECKLIST.md) · [güvenli dağıtım profili](deploy/secure-profile.tr.md). Hassas ayrıntıları herkese açık hata kayıtlarında paylaşma.

### Güvenlik ve gizlilik durumu

Operatörler için [güvenli dağıtım profilini](deploy/secure-profile.tr.md), [güvenlik politikasını](docs/SECURITY.md), [olay müdahale planını](docs/INCIDENT-RESPONSE.md) ve [OPSEC kontrol listesini](docs/OPSEC-CHECKLIST.md) uygulayın. Mesajlar, ekler ve LiveKit medyası istemci tarafında uçtan uca şifrelenir. İstemci tarafı şifreli yedek, tarayıcı verisi veya cihaz kaybında kimliği ve sarılı anahtarları korur. Yedek dosyasını ve passphrase’ini ayrı yerlerde tut. Fresh-register yalnız kimliği taşır, kanal geçmişini veya kanal üyeliğini taşımaz. Sunucu yine yönlendirme metadata'sını, zamanlamayı, hesap kimliklerini ve şifreli boyutları görür. Tarayıcı özel anahtarları şifreli blob'lardan yerel olarak açılır. Bağlı cihaz sırrının kalıcı tutulması WebAuthn PRF desteğine bağlıdır. Üretimde `docker-compose.tls.yml` veya eşdeğer HTTPS reverse proxy kullan, güçlü `LIVEKIT_SECRET` değerleri ayarla ve API/SFU portlarını genel arayüze açma. Ses oturumları kısa ömürlü token kullanır, anahtar rotasyonunda veya üyelik kaldırıldığında durur. Yayınlanan web bundle'larını bağımsız bütünlük manifestiyle karşılaştır. Host düzeyi veritabanı ve yedek şifrelemesi için [disk şifreleme rehberini](deploy/disk-encryption.tr.md) uygula. Genel instance çalıştırmadan önce [güvenlik yol haritasını](SECURITY-ROADMAP.md) ve [tehdit modelini](docs/guide.tr.md#tehdit-modeli-ve-bilinen-sınırlar) oku.

## Geliştirme

Node.js 22 ve npm ile proje kökünde CI kontrollerini çalıştır.

```bash
npm ci
npm -w server run build
test -f server/dist/index.js
npx -w web tsc -p tsconfig.json --noEmit
npm test
```

### Belirli testleri çalıştırma

Test paketi istemci tarafındaki kripto işlemlerini ve geçici veritabanlarıyla sunucu entegrasyonunu sınar.
Küçük değişikliklerde önce ilgili davranışı doğrulayan test dosyasını çalıştırabilirsin.

```bash
npx vitest run server/test/auth.test.ts
npx vitest run server/test/devices.test.ts
npx vitest run server/test/attachments.test.ts
```

## Katkıda bulunma

Yerel geliştirme için katkı rehberindeki adımlarla API ve Vite’ı ayrı terminallerde çalıştır.
Hata düzeltmelerinde sorunu tekrarlama adımlarını ve değişikliği nasıl test ettiğini paylaş.

[Geliştirme ve katkı rehberi](CONTRIBUTING.md) · [Mimari](ARCHITECTURE.md) · [Davranış kuralları](CODE_OF_CONDUCT.md)

## Lisans

[AGPL-3.0-or-later](LICENSE). Yazılımı değiştirirsen sürümünle ağ üzerinden etkileşime giren kullanıcılara ilgili kaynak koda ücretsiz erişim sun.
