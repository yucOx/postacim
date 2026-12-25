# Key-log checkpoint signing

CI workflow `.github/workflows/keylog-checkpoint.yml` runs daily at 04:23 UTC
and on manual dispatch. It fetches
`https://postacim.dev/api/keys/log/head`. A changed `tree_size` or Merkle
`root` is written atomically to `keylog-checkpoint.json` and committed by the
checkpoint bot.

## One-time key setup

Generate an Ed25519 key pair on a trusted offline machine:

```sh
openssl genpkey -algorithm ED25519 -out checkpoint-signing-key.pem
openssl pkey -in checkpoint-signing-key.pem -pubout -out scripts/checkpoint-public-key.pem
```

Keep `checkpoint-signing-key.pem` private. Add its exact PEM contents as the
GitHub Actions repository secret `CHECKPOINT_SIGNING_KEY`. Commit only
`scripts/checkpoint-public-key.pem`. Rotate secret and public key together.

Each signed file contains `tree_size`, `root`, `timestamp`, `server` and
`ci_signature`. Signature input is canonical JSON with those four fields in
that order. Legacy `head`, `count` and `checked_at` fields remain for old
clients. A verifier checks the Ed25519 signature before trusting the root,
then checks inclusion and consistency proofs against the live log.
