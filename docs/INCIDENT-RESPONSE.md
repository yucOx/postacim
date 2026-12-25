# Incident response playbook

## First response

1. Record UTC time, affected commit, host, CI run, secret scope and evidence.
2. Preserve logs and a read-only snapshot. Do not paste credentials into issues
   or chat.
3. Assign incident lead, communications owner and recovery owner.
4. Decide whether active sessions, releases, checkpoint, domain or data are in
   scope.

## Checkpoint signing-key compromise

1. Disable or revoke `CHECKPOINT_SIGNING_KEY` in GitHub Actions immediately.
2. Stop checkpoint workflow until replacement key is ready.
3. Generate a new Ed25519 pair and configure the new secret. Follow
   [checkpoint-signing.md](checkpoint-signing.md).
4. Replace the repository public-key placeholder in the same reviewed change.
5. Record old public-key fingerprint, compromise window and last trusted
   checkpoint.
6. Publish a signed replacement checkpoint and announce that checkpoints in
   the compromise window are untrusted.
7. Review GitHub audit log, branch protection, workflow changes and deploy
   artifacts. Rotate any credentials reachable from the CI job.

## Server or VPS compromise

1. Isolate host or deployment. Preserve forensic snapshot before rebuilding.
2. Rotate `LIVEKIT_SECRET`, LiveKit API credentials, deploy SSH keys, registry
   credentials, cloud/VPS tokens, backup credentials and CI secrets in that
   order of exposure. Session tokens are stored hashed, so there is no raw
   session-secret database to rotate. Revoke active sessions through the normal
   account/device controls when compromise may have exposed cookies or process
   memory.
3. Revoke or rotate checkpoint/release signing credentials if the host or CI
   path could read them.
4. Rebuild from a known-good commit on a clean host. Restore only verified
   encrypted backups. Check migrations and file permissions.
5. Compare key-log head, Merkle root, signed checkpoint and release manifest.
6. Keep the compromised host offline until evidence and credentials are
   contained.

### User announcement template — English

> **Security incident notice**
>
> On `<UTC dates>`, we detected unauthorized access affecting `<scope>`.
> End-to-end message plaintext was not available to the server by design, but
> `<metadata/session/deployment impact>` may have been exposed. We rotated
> affected credentials, invalidated `<sessions/releases/checkpoints>`, and
> rebuilt the service from `<commit>`. Users should `<logout/re-login/verify
> safety number>` and avoid backups or links from unofficial sources. Updates
> will be posted at `<URL>`.

### Kullanıcı duyurusu şablonu — Türkçe

> **Güvenlik olayı bildirimi**
>
> `<UTC tarihleri>` arasında `<kapsam>` etkileyen yetkisiz erişim tespit ettik.
> Tasarım gereği sunucu uçtan uca mesaj plaintext'ini göremez, ancak
> `<metadata/oturum/dağıtım etkisi>` açığa çıkmış olabilir. Etkilenen bilgileri
> döndürdük, `<oturum/yayın/checkpoint>` geçersizleştirdik ve servisi `<commit>`
> üzerinden temiz host'ta yeniden kurduk. Kullanıcılar `<çıkış/giriş/safety
> number doğrulaması>` yapmalı ve resmi olmayan yedek veya bağlantıları
> kullanmamalı. Güncellemeler `<URL>` adresinde yayımlanacak.

## Signing-key leak

Treat leaked release, checkpoint or public-key publishing credentials as a
trust incident. Freeze release/checkpoint publication, rotate signer and
public-key pair, identify the last trusted artifact, publish revocation notice,
and require fresh bundle/checkpoint verification before reopening.

## Dependency CVE

Dependabot alert → triage affected package and reachable code path → confirm
severity and exploitability → update to patched version → run build, typecheck,
focused tests and full CI → review lockfile diff → deploy canary → publish
advisory if user impact exists. If no patch exists, pin/mitigate, document the
exception and set an owner/date for re-check.
