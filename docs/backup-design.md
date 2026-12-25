# Encrypted client-side backup

Backup scope is identity material, device secrets and wrapped channel keys. Message history is intentionally excluded.

## Archive format

`.pgvbackup` is a versioned JSON envelope. Version 1 contains `magic: PGVBACKUP`, Argon2id parameters and salt, creation time, XChaCha20-Poly1305 nonce, ciphertext, tag and `metadata_mac`. Plaintext payload contains account metadata, v3/v5 `identity_blob`, optional `identity_rewrapped`, linked-device secrets (and optional PQ secrets), and wrapped channel/DM/GDM keys. `identity_rewrapped` is sealed with `H("postacim/backup-identity/v1" || encKey)` so offline fresh restore can open identity without the old account KEK.

Argon2id starts at 19 MiB, two iterations and 32-byte output. Encryption and metadata MAC use separate domain-separated subkeys. Every parse, schema, MAC and AEAD failure returns the same generic invalid-archive error.

## Restore modes

- **Current account**. After login, archive identity public material must match account identity. Wrapped keys merge locally, retaining current key versions. Active device secrets may be wrapped with the device lock. Revoked or unknown devices are never registered automatically and require QR/primary approval.
- **Fresh register**. A new account registration imports identity through the explicit backup endpoint. A new password KEK re-wraps identity. Linked devices, channel membership, message history and server-side channel state do not move. Wrapped keys remain local and have no server meaning on a new instance.

G-3b adds offline fresh restore. Version 1 archives without `identity_rewrapped` remain readable for same-server restore but clearly reject offline fresh restore. When both old-KEK and rewrapped identities are available, they must match.

## Passphrase and recovery

Backup passphrase must be at least 12 characters or four words. Six-to-eight digit PINs are rejected. Export checks actual account-password equality through derived auth material. Recovery words are not stored client-side for comparison, so equality cannot be checked. UI gives recovery-word reuse warning.

## PQ and device secrets

PQ secret is included when available so device replacement can continue epoch setup. Without a PRF-backed device lock, restored device secrets are session-only. Backup file and passphrase must be stored separately. Postacim never requests a backup passphrase through a website or support message.

## Threat boundary

| Protects | Does not protect |
|---|---|
| Browser storage loss, device loss, and local identity/key recovery | A thief holding both archive and passphrase |
| Offline identity recovery with authenticated archive and rewrap | Phishing, malicious web JavaScript, or a compromised active device |
| Tampering and wrong-passphrase attempts | Server compromise, membership metadata, or message-history recovery |

Backup is an encrypted export, not an account lock or server snapshot. Fresh-register keeps primary approval and QR linking requirements for linked devices.
