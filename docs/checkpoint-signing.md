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


## Checkpoint branch (25 Aralık 2026)

`main` branch protection modernized to rulesets; GITHUB_TOKEN pushes from
workflows cannot bypass protection on personal repositories. The signed
checkpoint is therefore written to the unprotected `checkpoints` branch:

- canonical file: `https://raw.githubusercontent.com/yucOx/postacim/checkpoints/keylog-checkpoint.json`
- clients fetch this URL (constants in `web/src/crypto/keyTransparency.ts`
  and `web/src/lib/keytransparency.ts`)
- the workflow compares against the remote copy on `checkpoints` and writes
  there on change
- `main` keeps the public-key placeholder and full protection (pull request
  rule, no force pushes, admin bypass only)


## Rotasyon kontrol listesi (2026-12-27 güncellemesi)

Keypair rotasyonu ÜÇ kopyayı birlikte döndürür — eksik dönerse istemci
doğrulaması sessizce kör kalır (25-26 Aralık bulgusu):

1. GitHub secret `CHECKPOINT_SIGNING_KEY` (özel anahtar)
2. `scripts/checkpoint-public-key.pem` (repo doğrulayıcı)
3. `web/src/crypto/keyTransparency.ts` içindeki
   `CHECKPOINT_PUBLIC_KEY_B64` (istemciye gömülü sabit — export'lu;
   `web/src/crypto/checkpointKey.test.ts` sürüklenmeyi CI'da yakalar)

Ayrıca: kişisel repoda GITHUB_TOKEN main'e bypass alamaz; imzalı
checkpoint korumasız `checkpoints` branch'ine yazılır (yukarıda).
