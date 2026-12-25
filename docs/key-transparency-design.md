# Key Transparency — D1+D2

## Merkle log

`key_log.entry_hash` values form an RFC 6962-style binary Merkle tree. Leaf
hash is `SHA-256(0x00 || entry_hash_bytes)` and internal hash is
`SHA-256(0x01 || left || right)`. Server head exposes `tree_size` and `root`.

Proof endpoints are rate-limited and `no-store`:

- `GET /keys/log/proof/inclusion?index=&tree_size=` returns leaf, root and sibling hashes.
- `GET /keys/log/proof/consistency?old=&new=` returns old/new roots and RFC consistency path.

Existing `/keys/log` pagination and append-only hash-chain checks remain in place. Root is recalculated from the small log on each head request. No schema migration or running-root column is needed.

## Signed checkpoint

Daily CI fetches live `/keys/log/head` and writes `keylog-checkpoint.json` atomically. Canonical signed body contains `tree_size`, `root`, `timestamp` and `server` in that order. Ed25519 signature uses CI secret `CHECKPOINT_SIGNING_KEY`. Repository public key and one-time setup are documented in [checkpoint-signing.md](checkpoint-signing.md). Operator generates the pair once, configures the secret, commits the public-key placeholder, and rotates secret plus public-key file together.

Client fetches checkpoint from GitHub raw, verifies signature and rejects checkpoints older than seven days. Checkpoint root and tree size must equal live head. This gives fresh accounts an out-of-band first-connection signal against server-only MITM. If operator controls both server and repository, no independent trust separation exists. There is no witness network. Federated witnesses are a separate future design gate.

## Client pipeline

1. Fetch full key log and `/keys/log/head`.
2. Verify entry hash chain and Merkle root.
3. Verify signed GitHub checkpoint when present.
4. First valid `{tree_size, root}` becomes metadata-integrity-protected TOFU baseline.
5. Later heads require RFC consistency proof before baseline advances.
6. Safety-number and device-key entries require inclusion proof.
7. Proof, root or checkpoint mismatch triggers existing red key-log warning. Message reading remains available. Key changes fail closed until warning is resolved.

Existing `keylog_head` gossip remains an additional observational signal. It does not replace Merkle proofs or the signed checkpoint.
