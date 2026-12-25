# Secure deployment profile

This profile selects safe defaults and verification steps. Detailed setup
remains in the linked deployment guides.

## Required profile

1. Use `docker-compose.tls.yml` or an equivalent HTTPS reverse proxy. Do not
   expose the server or web container directly.
2. Bind API, WS and LiveKit upstreams to private interfaces. API/SFU public
   ports must be closed at firewall and provider level.
3. For Tor, follow [tor-hidden-service.md](tor-hidden-service.md). Messaging
   works through onion. WebRTC media does not traverse Tor. Disable voice and
   screen sharing for a Tor-only privacy profile rather than assuming it is
   covered.
4. Put database and backup paths on encrypted host storage. Follow
   [disk-encryption.md](disk-encryption.md), including restore drills.
5. Keep admin, SSH, Docker socket, `.env`, backup credentials and CI secrets
   outside the web container. Restrict admin endpoints to VPN/allowlist.

## Verification

```bash
docker compose -f docker-compose.tls.yml config
ss -tlnp
sudo nginx -t
curl -fsSI https://<DOMAIN>/ | grep -i strict-transport-security
curl -fsSI https://<DOMAIN>/api/keys/log/head | grep -i cache-control
sudo ufw status verbose
docker ps --format 'table {{.Names}}\t{{.Ports}}'
```

Expected result: only the intended TLS listener is public, upstream ports are
private, HSTS is present, key-log responses are `no-store`, and no container
publishes database, API or LiveKit admin ports to `0.0.0.0`.

Review [vps-fresh-install.md](vps-fresh-install.md),
[tor-hidden-service.md](tor-hidden-service.md), and
[disk-encryption.md](disk-encryption.md) for provider-specific steps.


### Log retention

Postacim instances are privacy products: IP addresses and request timing must not accumulate on the server.

- Host nginx (`deploy/nginx-postacim.conf`) ships with `access_log off;` — an
  anonymized opt-in (`combined_anon`) is provided for operators who need abuse
  debugging. Enable it consciously, rotate and delete aggressively.
- The container nginx (`web/nginx.conf`) disables its access log and sets
  `error_log` to crit.
- journald on the host: set `Storage=volatile` and `MaxRetentionSec=1day` in
  `/etc/systemd/journald.conf` — volatile storage never writes to disk.
- Cloudflare and the VPS provider may log independently — review their
  retention dashboards; Cloudflare has its own log settings.
- Verify: `ls /var/log/nginx/` shows no growing access log, and
  `journalctl --disk-usage` stays small.
