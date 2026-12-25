# Güvenli dağıtım profili

Bu profil güvenli varsayılanları ve doğrulama komutlarını seçer. Ayrıntılı
kurulum mevcut rehberlerde kalır.

## Zorunlu profil

1. `docker-compose.tls.yml` veya eşdeğer HTTPS reverse proxy kullan. Server ve
   web container'ını doğrudan internete açma.
2. API, WS ve LiveKit upstream'lerini özel arayüzlere bağla. API/SFU public
   portlarını firewall ve sağlayıcı seviyesinde kapat.
3. Tor için [tor-hidden-service.md](tor-hidden-service.md) rehberini izle.
   Mesajlaşma onion üzerinden çalışır. WebRTC medya Tor'dan geçmez. Yalnız Tor
   profili istiyorsan voice ve ekran paylaşımını kapat.
4. Veritabanı ve yedek yollarını host şifreli volume üzerinde tut.
   [disk-encryption.tr.md](disk-encryption.tr.md) rehberini ve restore
   tatbikatlarını uygula.
5. Admin, SSH, Docker socket, `.env`, yedek bilgileri ve CI secret'larını web
   container'ından uzak tut. Admin uçlarını VPN/allowlist ile sınırla.

## Doğrulama

```bash
docker compose -f docker-compose.tls.yml config
ss -tlnp
sudo nginx -t
curl -fsSI https://<DOMAIN>/ | grep -i strict-transport-security
curl -fsSI https://<DOMAIN>/api/keys/log/head | grep -i cache-control
sudo ufw status verbose
docker ps --format 'table {{.Names}}\t{{.Ports}}'
```

Beklenen sonuç: yalnız hedeflenen TLS listener public olur, upstream portları
özel kalır, HSTS bulunur, key-log yanıtları `no-store` olur ve hiçbir container
veritabanı, API veya LiveKit admin portunu `0.0.0.0` üzerinde yayınlamaz.

[vps-fresh-install.md](vps-fresh-install.md),
[tor-hidden-service.md](tor-hidden-service.md) ve
[disk-encryption.tr.md](disk-encryption.tr.md) sağlayıcıya özgü adımları içerir.


### Log retention

Postacim instance'ları gizlilik ürünüdür: IP adresleri ve istek zamanlaması sunucuda birikmemelidir.

- Host nginx (`deploy/nginx-postacim.conf`) `access_log off;` ile gelir — abuse-debug gerektiren operatör için anonimleştirilmiş opt-in (`combined_anon`) mevcut. Bilinçli açın, agresif rotate+silin.
- Container nginx (`web/nginx.conf`) access log'unu kapatır, `error_log` crit seviyesine çekilir.
- Host'ta journald: `/etc/systemd/journald.conf` içinde `Storage=volatile` ve `MaxRetentionSec=1day` — volatile storage diske yazmaz.
- Cloudflare ve VPS sağlayıcı bağımsız log tutabilir — retention panellerini gözden geçirin.
- Doğrula: `ls /var/log/nginx/` büyüyen access log göstermemeli, `journalctl --disk-usage` küçük kalmalı.
