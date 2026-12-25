# Disk encryption — host-level protection for postacim data

> This guide keeps database files and backups encrypted at rest. It changes deployment configuration only. It does not change application code or the end-to-end encryption protocol.

## 0. Scope and honest boundary

Host-level encryption is the default for self-hosted deployments. It protects a powered-off disk, detached volume, snapshot, or stolen backup media when the unlock key is unavailable.

It does **not** protect plaintext held by a running process, a logged-in administrator, a compromised kernel, or a root-level attacker. A server compromise can still read SQLite pages after the volume is unlocked. Application E2EE remains the protection against the server learning message plaintext.

## 1. Encrypted VPS volume with LUKS

Use a separate data volume for the repository's persistent database and upload paths. Confirm device names carefully. The following example **destroys data on `/dev/disk/by-id/<DATA_DEVICE>`**.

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

Store the database under a root-owned directory and grant the container or service only the required path:

```bash
install -d -o root -g root -m 700 /srv/postacim-data/db
install -d -o root -g root -m 700 /srv/postacim-data/backups
# Set the service UID/GID explicitly for your deployment, then:
chown <SERVICE_UID>:<SERVICE_GID> /srv/postacim-data/db
chmod 700 /srv/postacim-data/db
```

Add a persistent mount entry after testing the mount. Do not put a LUKS passphrase in `/etc/fstab` or the repository `.env`:

```fstab
/dev/mapper/postacim-data /srv/postacim-data ext4 defaults,nodev,nosuid 0 2
```

At boot, unlock interactively or through the VPS provider's secret/unlock workflow, then mount before starting Docker:

```bash
cryptsetup open "$DATA_DEVICE" postacim-data
mount /srv/postacim-data
docker compose up -d
```

For unattended boot, use a cloud KMS or provider-managed encrypted volume workflow. Keep the unlock material outside the host filesystem where possible. Test recovery from a fresh rescue host before relying on automation.

## 2. Provider-managed encrypted volumes

Prefer provider encryption for the block volume, with a customer-managed key when the provider supports it.

- **AWS EBS** — enable EBS encryption by default. Use a customer-managed KMS key for controlled rotation and access logs. Snapshots inherit encryption; verify cross-account and cross-region copy policy.
- **Hetzner** — use an encrypted LUKS volume inside the VPS. Treat provider snapshots and backups as separate copies and encrypt them before upload.
- **DigitalOcean** — use encrypted volumes where offered, but keep application backups independently encrypted. Provider account access can expose snapshots to an authorized operator.

Provider-managed encryption and LUKS are complementary. Provider encryption protects the provider storage layer. LUKS keeps the unlock boundary under operator control inside the guest.

## 3. Encrypted backups

Backups must remain encrypted after leaving the host. Keep repository keys in a secret manager or an offline operator-controlled location. Do not commit keys or place them beside backup archives.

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

Run a restore drill at least once per release cycle. Verify the restored SQLite file opens, migrations complete without data loss, and the service can start with a newly provisioned host. A backup that has never been restored is not a recovery plan.

## 4. Permissions and operational checks

- Keep `/srv/postacim-data`, database files, `.env`, LUKS key material, and backup credentials out of the web container.
- Use `chmod 600` for `.env` and secret files. Use `chmod 700` for database and backup directories.
- Bind API and SFU ports to the intended private interface. Host encryption does not replace firewalling, HTTPS, or least privilege.
- Review `journalctl`, Docker bind mounts, snapshot policies, and backup logs for accidental plaintext copies.
- Rotate provider IAM credentials and backup repository credentials independently from the application session secret.

## 5. SQLCipher status

SQLCipher would add page-level SQLite encryption, so an unlocked host or a process with database access would still need the database key to read pages. It is **optional** because host-level encryption is the supported default and SQLCipher currently adds native build and operational complexity to `better-sqlite3`.

SQLCipher may be accepted later only after all of these are demonstrated:

1. `better-sqlite3` rebuilt against a maintained SQLite source with `SQLITE_HAS_CODEC`; no unreviewed fork dependency.
2. Reproducible Docker and CI builds, including native ABI checks.
3. Measured read/write latency, startup, backup, and database-size impact against this workload.
4. Offline export/import migration with backup rollback and a documented restore drill.
5. Database key delivery through a secret manager or equivalent deployment secret channel. No hard-coded passphrase and no key derivation from a user password.

References: [cryptsetup/LUKS](https://gitlab.com/cryptsetup/cryptsetup), [AWS EBS encryption](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-encryption.html), [restic](https://restic.readthedocs.io/), [BorgBackup](https://borgbackup.readthedocs.io/), and [SQLCipher](https://www.zetetic.net/sqlcipher/).
