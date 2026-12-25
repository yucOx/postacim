# Faz 5 v5 message MAC design

## Threat target

| Surface | v4 | v5 |
|---|---|---|
| External proof | Ed25519 signature makes sender attribution transferable | Group MAC is verifiable by participants, without third-party proof |
| Forged sender | Signature rejects a forged `sender_id` | MAC binds `sender_id`, device, epoch, step and ciphertext |
| Server `sender_id` | Routing metadata plus cryptographic sender input | Routing/display metadata only; clients reject MAC mismatch |

v5 uses group-shared epoch material. Any member holding that material can
produce a valid MAC. This intentionally preserves deniability and gives up
member-to-member non-repudiation. UI calls this **participant verification**.

## MAC construction

```text
step_mac_key = H("postacim/msg-mac/v5" || epoch_key || sender_id || device_id || step)
```

MAC input is canonical byte concatenation:

```text
version || channel_id || scope || sender_id || device_id || step ||
dh_header || aad || ciphertext
```

`step_mac_key` is per-step. It follows the RAM-only skipped-key lifetime and
never enters localStorage or server storage. v5 keeps v4 AEAD nonce and
ciphertext behavior. `PAD_MAGIC_V5 = 0x05` identifies the encrypted payload and
the 32-byte MAC is carried in the opaque ciphertext envelope.

### Key hygiene

Ratchet roots, skipped message keys, epoch-derived key material and decrypted
backup material are JavaScript `Uint8Array` values. At discard points the
implementation performs best-effort `fill(0)` cleanup for owned buffers and
clears bounded caches. JavaScript garbage collection, copies made by crypto
libraries, browser snapshots and devtools memory are outside this guarantee.
This reduces residual lifetime in RAM, but does not provide native constant-time
zeroization.

## Identity and voice boundaries

`sign_public_key` remains in the key log. It is still needed for safety numbers,
identity fingerprints, v4 history, device records and `dh_update` notices.
`voice:attest` remains Ed25519-signed. Voice membership attribution has a
separate operational threat model and is documented as an explicit
non-repudiation surface.

## Migration and downgrade

`V5_CUTOVER_MS` is a fixed client constant. Before cutover, new messages retain
v4 signing. After cutover, v5 MAC messages are mandatory. v1/v2/v4 history
remains readable through its existing paths. A post-cutover v4 or unsigned
message is rejected. Capability and version negotiation must be bound to the
rekey transcript in later rollout work, so a peer cannot force downgrade.

## PQ implementation status

v5-2 adds epoch-level X25519 + ML-KEM-768 hybrid setup with a domain-separated
dual-input KDF. Web client uses `@noble/post-quantum` 0.2.x through
`@noble/post-quantum/ml-kem` (about 16 KB package code). Local benchmark results
are keygen p50 0.39 ms, encaps p50 0.43 ms and decaps p50 0.47 ms, with all
three p95 values below 0.75 ms. PQ is carried once per epoch, never per
message. Per-message PQ ratcheting remains a separate design gate.

Each active device stores its ML-KEM public key in `users_devices.pq_public_key`.
It is distributed through the requester-scoped `bootstrap.pq_public_keys` field,
outside `key_log`, which remains the identity and safety-number ledger. Rekey
frames carry `pq_ciphertexts` as an opaque device-id map. `coveredPqMap` guards
coverage during client handling. A partial map is stripped and the client uses
the existing DH-only path, so a PQ-less device never becomes locked out.

PQ secret material is wrapped with the existing device KEK when a PRF-backed
device unlock is available. Without PRF, the client uses an in-memory,
session-only keypair and re-registers its public key on the next session. The
registration endpoint is rate limited to 5 requests per hour. This leaves a
deliberate persistence boundary for browsers without PRF support.
