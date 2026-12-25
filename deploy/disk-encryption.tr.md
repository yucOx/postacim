# Disk şifreleme — postacim için host düzeyi koruma

> Bu rehber veritabanı dosyalarını ve yedekleri at-rest şifreler. Yalnız dağıtım yapılandırmasını değiştirir. Uygulama koduna veya uçtan uca şifreleme protokolüne dokunmaz.

## 0. Kapsam ve dürüst sınır

Self-hosted dağıtımlarda varsayılan disk koruması host düzeyi şifrelemedir. Kilit açma anahtarı yokken kapalı diski, ayrılmış volume'u, snapshot'ı veya çalınmış yedek medyasını korur.

Çalışan process'in tuttuğu plaintext'i, oturum açmış yöneticiyi, ele geçirilmiş kernel'i veya root yetkili saldırganı korumaz. Volume açıldıktan sonra sunucu ele geçirilirse SQLite sayfaları okunabilir. Uygulama E2EE'si sunucunun mesaj plaintext'ini öğrenmesine karşı ayrı korumadır.

## 1. LUKS ile şifreli VPS volume'u

Repo'nun kalıcı veritabanı ve upload yolları için ayrı data volume kullan. Cihaz adını dikkatle doğrula. Aşağıdaki örnek `/dev/disk/by-id/<DATA_DEVICE>` içindeki veriyi **siler**.

```bash
apt-get update -qq
apt-get install -y cryptsetup
ls -l /dev/disk/by-id/
export DATA_DEVICE=/dev/disk/by-id/<DATA_DEVICE>
cryptsetup luksFormat --type luks2 "$DATA_DEVICE"
cryptsetup open "$DATA_DEVICE" postacim-data
mkfs.ext4 -L postacim-data /dev/mapper/postacim-data
mkdir -p /srv/postacim-data
mount /dev/mapper/postacim-data /srv/postacim-data
chmod 700 /srv/postacim-data
```

Veritabanını root sahipli dizinde tut ve container veya service hesabına yalnız gerekli yolu ver:

```bash
install -d -o root -g root -m 700 /srv/postacim-data/db
install -d -o root -g root -m 700 /srv/postacim-data/backups
# Dağıtımındaki service UID/GID değerlerini belirledikten sonra:
chown <SERVICE_UID>:<SERVICE_GID> /srv/postacim-data/db
chmod 700 /srv/postacim-data/db
```

Mount'u test ettikten sonra kalıcı mount kaydı ekle. LUKS parolasını `/etc/fstab` veya repo `.env` içine koyma:

```fstab
/dev/mapper/postacim-data /srv/postacim-data ext4 defaults,nodev,nosuid 0 2
```

Otomatik olmayan açılışta önce volume'u aç, sonra Docker'ı başlat:

```bash
cryptsetup open "$DATA_DEVICE" postacim-data
mount /srv/postacim-data
docker compose up -d
```

Otomatik açılış gerekiyorsa cloud KMS veya sağlayıcının secret/unlock akışını kullan. Unlock materyalini mümkünse host dosya sisteminin dışında tut. Otomasyona güvenmeden önce kurtarma host'unda test et.

## 2. Sağlayıcı şifreli volume'ları

Destekleniyorsa customer-managed key ile sağlayıcı şifrelemesini etkinleştir.

- **AWS EBS** — EBS encryption by default aç. Anahtar rotasyonu ve erişim kayıtları için customer-managed KMS key kullan. Snapshot ve cross-region kopya politikasını doğrula.
- **Hetzner** — VPS içinde LUKS volume kullan. Sağlayıcı snapshot ve yedeklerini ayrı kopyalar olarak gör, upload öncesi ayrıca şifrele.
- **DigitalOcean** — Sunulan encrypted volume seçeneğini kullan, fakat uygulama yedeklerini bağımsız şifrele. Hesap erişimi olan yetkili snapshot'ları görebilir.

Sağlayıcı şifrelemesi ve LUKS birbirinin alternatifi değildir. Sağlayıcı katmanını ve guest içindeki unlock sınırını ayrı korurlar.

## 3. Şifreli yedekler

Host dışına çıkan her yedek şifreli kalmalı. Repo anahtarını secret manager veya offline operatör kontrolündeki yerde tut. Anahtarları commit etme, arşivlerin yanına koyma.

### restic

```bash
export RESTIC_REPOSITORY=s3:s3.amazonaws.com/<BUCKET>/postacim
export AWS_ACCESS_KEY_ID=<BACKUP_ACCESS_KEY>
export AWS_SECRET_ACCESS_KEY=<BACKUP_SECRET>
export RESTIC_PASSWORD_COMMAND='secret-tool lookup service postacim-restic'
restic init
restic backup /srv/postacim-data/db /srv/postacim-data/config
restic snapshots
restic check
restic restore latest --target /tmp/postacim-restore-test
```

### borg

```bash
export BORG_REPO=ssh://backup@example.net/./postacim
export BORG_PASSPHRASE_COMMAND='secret-tool lookup service postacim-borg'
borg init --encryption=repokey-blake2 "$BORG_REPO"
borg create --stats "$BORG_REPO"::'{now}' /srv/postacim-data/db /srv/postacim-data/config
borg check "$BORG_REPO"
borg extract "$BORG_REPO"::latest --list
```

Her release döngüsünde en az bir restore tatbikatı yap. Restore edilen SQLite dosyasının açıldığını, migration'ların veri kaybetmeden tamamlandığını ve servisin yeni host'ta başlayabildiğini doğrula. Hiç restore edilmemiş yedek kurtarma planı değildir.

## 4. İzinler ve işletim kontrolleri

- `/srv/postacim-data`, veritabanı dosyaları, `.env`, LUKS key materyali ve yedek bilgilerini web container'ından uzak tut.
- `.env` ve secret dosyalarında `chmod 600`, veritabanı ve yedek dizinlerinde `chmod 700` kullan.
- API ve SFU portlarını yalnız hedeflenen özel arayüze bağla. Host şifrelemesi firewall, HTTPS veya least privilege yerine geçmez.
- `journalctl`, Docker bind mount'larını, snapshot politikalarını ve yedek loglarını plaintext kopyalar için gözden geçir.
- Sağlayıcı IAM ve yedek repo bilgilerini uygulama session secret'ından bağımsız döndür.

## 5. SQLCipher durumu

SQLCipher SQLite sayfa şifrelemesi ekler. Böylece host açılmış olsa bile veritabanı anahtarı olmadan sayfaların okunması zorlaşır. **Opsiyoneldir**, çünkü host-level şifreleme desteklenen varsayılandır ve `better-sqlite3` için native build/işletim karmaşıklığı getirir.

SQLCipher ancak şu koşulların tümü gösterilince kabul edilebilir:

1. `better-sqlite3`, `SQLITE_HAS_CODEC` içeren bakımı sürdürülen SQLite kaynağıyla yeniden üretilecek; incelenmemiş fork bağımlılığı olmayacak.
2. Native ABI kontrolleri dahil tekrarlanabilir Docker ve CI build'leri olacak.
3. Bu workload için okuma/yazma gecikmesi, startup, yedek ve veritabanı boyutu etkisi ölçülecek.
4. Offline export/import migration, backup rollback ve belgelenmiş restore tatbikatı yapılacak.
5. Veritabanı anahtarı secret manager veya eşdeğer deployment secret kanalıyla sağlanacak. Sabit passphrase veya kullanıcı parolasından türetim kullanılmayacak.

Kaynaklar: [cryptsetup/LUKS](https://gitlab.com/cryptsetup/cryptsetup), [AWS EBS şifrelemesi](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-encryption.html), [restic](https://restic.readthedocs.io/), [BorgBackup](https://borgbackup.readthedocs.io/) ve [SQLCipher](https://www.zetetic.net/sqlcipher/).
