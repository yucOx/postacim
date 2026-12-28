# postacim 🕊️

[![CI](https://github.com/yucOx/postacim/actions/workflows/ci.yml/badge.svg)](https://github.com/yucOx/postacim/actions/workflows/ci.yml)
[![AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)

English · **[Türkçe](README.tr.md)**

Self-hosted chat with end-to-end encrypted messages, voice, video and screen sharing, plus concrete security layers for deniability, post-quantum key agreement, encrypted device sessions and key transparency. Create a community with text and voice channels, or start a direct or group conversation. Registration takes a nickname and password. Store your 12 recovery words offline.

## Documentation

| Area | References |
|---|---|
| **Understand** | [Technical guide](docs/guide.md) · [Protocol designs](docs/faz5-v5-design.md), [key transparency](docs/key-transparency-design.md), [backup](docs/backup-design.md), [multi-device](docs/faz7-multidevice-design.md), [DH ratchet](docs/faz5-dh-ratchet-design.md) · [Threat model](docs/guide.md#threat-model-and-known-limits) |
| **Deploy** | [VPS setup](deploy/vps-fresh-install.md) · [Networking](docs/NETWORKING.md) · [Secure deployment profile](deploy/secure-profile.md) · [Disk encryption](deploy/disk-encryption.md) |
| **Secure** | [Security policy](docs/SECURITY.md) · [Incident response](docs/INCIDENT-RESPONSE.md) · [Operator OPSEC](docs/OPSEC-CHECKLIST.md) · [Security roadmap](SECURITY-ROADMAP.md) |
| **Audit** | [Security review](docs/SECURITY-REVIEW.md) · [Audit funding](docs/AUDIT-FUNDING.md) · [Changelog](CHANGELOG.md) |

## Lessons from the field

- **2026-12-27:** Sealed-sender v6 shipped with green unit tests. Real clients broke within hours. Unit tests validate your model, not the wire contract. The tests used explicit sender IDs while production sent sealed frames.
- Every desktop release now runs real-Electron E2E before release. Registration, friendship, two-way DM decryption, avatar zoom and no security band pass **11/11**.
- Every fix started with a regression test reproducing the production failure, then red-to-green verification. No exceptions.
- We removed browser console diagnostics that exposed key material. CI now blocks console logging in web cryptography, state management, and key transparency code.
- Every rate limit is behavior. The 30 proofs-per-minute limit silently labeled half of large contact lists unverifiable. The client already had the full log, so inclusion paths are now derived locally with zero proof requests.
- One unstable selector was enough to blank the entire application. React's `getSnapshot` caching rules are production concerns.
- Blanket distrust is a shortcut. Instead of saying “trust no key on this server,” the client names the keys it could not verify.
- Today's evidence is concrete: **788 tests**, an **184-entry** key-log chain verified end to end and **9 production fixes** closed through the day.

[Open postacim](https://postacim.dev) · [Desktop client](https://github.com/yucOx/postacim-cli) · [Technical guide](docs/guide.md) · [Changelog](CHANGELOG.md)

[![Design channel with a shared illustration, reactions and replies](docs/screenshots/desktop.png)](docs/screenshots/desktop.png)

<details>
<summary>See the friends list and mobile chat</summary>

<p>
  <img src="docs/screenshots/friends.png" width="70%" alt="Friends list, online contacts and incoming requests">
  <img src="docs/screenshots/mobile.png" width="19%" alt="Mobile channel with a shared image and replies">
</p>

</details>

*Screenshots use sample accounts.*

[Features](#features) · [Security and privacy](#security-and-privacy) · [Local setup](#local-setup) · [Message flow](#message-flow) · [Cryptography](#cryptography) · [Documentation](#documentation) · [Development](#development)

## How it works

1. **Create an account.** Choose a nickname and password. Keep the 12 recovery words offline.
2. **Find a conversation.** Add a friend or join a community. Press `Ctrl+K` or `⌘K` to open the quick switcher. Use `@` for people and `#` for channels.
3. **Send a message.** Your device encrypts it, the server relays the encrypted content and the recipient opens it on their device. See [message flow](#message-flow) for the technical details.
4. **Start a call.** Test your devices under Voice and Video. Drag the divider to resize chat. Screen sharing moves chat to the right when there is enough room.

[Open the interactive walkthrough](https://postacim.dev/#/nasil-calisir)

<details>
<summary>Preview the message walkthrough</summary>

![How it works with the first step of a message from Alice to Bob](docs/screenshots/how.png)

</details>

## Features

### Communities and moderation

- Create private communities with separate text and voice channels.
- Share an open invite, invite a specific person or review requests to join.
- Set a join password and assign admins to manage channels and membership.
- Remove or ban a member. Affected channels pause until an owner or admin renews the keys.

### Conversations

- Tap the microphone in an empty composer and choose **Record** for up to two minutes. Listen back, choose **Attach recording**, then send. The clip, duration and waveform travel as an encrypted attachment.
- Open the paperclip menu to search GIFs, stickers and emoji locally or import your own images. Custom emoji are sent as individual image attachments.
- Use the message menu to pin a message for everyone, save a private favorite or follow a thread. Thread replies also appear in chat.
- Review up to 50 recent notifications per session. Set private friend nicknames and customize keyboard shortcuts in Settings.
- Keep text drafts in memory when switching chats in the same window. Reloading or signing out clears them.
- Jump to the latest messages from the unread counter. Browse images with the arrow keys and zoom with `+` / `-`.
- Preview 19 notification sounds with independent alert volume.
- Set an optional banner, bio, status and activity. See [profile visibility and storage](PRIVACY.en.md).
- Send friend requests by nickname. Direct conversations require an accepted request.
- Start a group conversation with friends. Membership changes rotate the group key.
- Choose when a message expires, after one hour, one day or one week.
  The client remembers the setting for each conversation.
- Track unread messages per channel and customize individual notification sounds.

### Themes

**Ocean** is the default. Your saved preference is preserved. Choose a theme in **What’s new** on first sign-in or go to **Settings → Account → Choose theme** anytime. Your choice stays on this device.

| Ocean · teal | Night · amber | AMOLED · black |
| :---: | :---: | :---: |
| [![Ocean](docs/screenshots/ocean-en.png)](docs/screenshots/ocean-en.png) | [![Night](docs/screenshots/night-en.png)](docs/screenshots/night-en.png) | [![AMOLED](docs/screenshots/amoled-en.png)](docs/screenshots/amoled-en.png) |

### Voice, video and screen sharing

- Enable background blur from call controls. Processing runs locally on supported devices. Some background details may remain visible.
- Expand **Incoming media** to see packet loss, the highest jitter across streams and total receive bitrate.
- Tap a person in a one-to-one call to focus. Tap the floating preview to swap views or the large view to return to the grid.
- Check connection quality per participant. If the OBS virtual camera is busy, open a windowed projector in OBS and select that window for video-only screen sharing.
- Join a voice room or call a friend directly from a conversation.
- Switch between grid and focus views, or use picture-in-picture where supported.
- Change microphone, camera and supported audio outputs during a call.
- Share a screen or window. Available sources and system audio depend on the browser and OS.

### Accounts and devices

- Register without an email address or phone number.
- Recover access with your 12 words. Keep them separate from your password.
- Approve new devices from your primary device and revoke lost devices in Settings.
- Linked devices receive a persistent encrypted identity blob and an independent device-bound session. Revoking a device clears its blob, revokes its sessions and closes its live connections immediately.
- QR linking lets devices join asynchronously, so both devices do not need to be online at the same time. Primary-device approval and four-emoji SAS comparison are mandatory. Browsers without camera scanning can use the manual invite code.
- Browsers without WebAuthn PRF can use a linked session for its current lifetime, but cannot persist the device secret for reload restore.
- Compare device fingerprints over a separate trusted channel.

### Security and privacy

- **Persistent linked devices.** Linked devices carry an encrypted identity blob and an independent device-bound session. Revoking a device removes its blob, closes its sessions and cuts live connections immediately.
- **Asynchronous QR linking.** A device can claim a QR invitation later, so both devices do not need to be online together. Primary approval and a mandatory four-emoji SAS comparison protect the handoff, with camera and manual-code fallback.
- **Message deniability.** New v5 messages use a participant MAC instead of a public sender signature. Verification combines conversation-shared MAC key material with the server's recorded sender; a malicious server colluding with a member can make a valid MAC and attribute a message to another member. A captured message still does not provide third-party proof that it came from you.
- **Post-quantum epochs.** ML-KEM-768 is combined with classical DH when an epoch is established. This protects new epoch setup without claiming that every historical message or every media frame is post-quantum.
- **Encrypted client backups.** `.pgvbackup` exports identity material, device secrets and wrapped keys. Restore can target the current server or a fresh register on a new server, including offline identity rewrap, while message history is intentionally excluded.
- **Key transparency.** An RFC 6962 Merkle key log, inclusion and consistency proofs, and a CI-signed checkpoint help detect altered key history. The checkpoint remains tied to the operator's repository when both are controlled by one operator.
- **Registration lock.** An optional PIN protects sensitive account deletion and recovery flows without entering message or identity key derivation.
- **Metadata reduction.** Size buckets, 60-second presence coalescing, typing debounce, fixed noise buckets and optional message-delay profiles reduce observable patterns. They do not hide the server's social graph, timing or voice-room metadata completely.
- **Operator hardening.** Host disk-encryption guidance, a secure deployment profile, incident-response playbook, OPSEC checklist and vulnerability-reporting policy turn the security model into repeatable deployment work.

## Local setup

Use Linux with Git, Docker and Compose v2. LiveKit uses host networking and can expose media ports beyond localhost. Use a trusted network. For public deployments, follow the [VPS guide (Turkish)](deploy/vps-fresh-install.md) and configure HTTPS.

In a fresh clone, prepare the local configuration and generate a LiveKit key pair.

```bash
git clone https://github.com/yucOx/postacim.git
cd postacim
cp .env.example .env
cp livekit/livekit.local.yaml.example livekit/livekit.yaml
docker run --rm livekit/livekit-server:v1.13.1 generate-keys
```

In `.env`, replace `LIVEKIT_API_KEY` and `LIVEKIT_SECRET` with the generated values. Set `LIVEKIT_URL=http://localhost:8080/livekit`. Keep secrets out of Git.

```bash
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/health
```

Expect `{"ok":true}`. Open [localhost:8080](http://localhost:8080). If you change `WEB_PORT`, update both URLs and `LIVEKIT_URL`. Stop with `docker compose down`. Data stays in `./data/` by default.

### Try it with two browser profiles

1. In the first profile, create an account, a community and a text channel.
2. In a separate profile, register another account. Invite it from the first profile.
3. Exchange messages and join the same voice room. Use headphones to avoid feedback.
4. Remove the second account. Renew the channel keys and send a new message.
   The removed account should no longer receive new messages.

To check startup problems, inspect service status and recent logs.

```bash
docker compose ps
docker compose logs --tail=80 server web livekit
```

## Architecture

| Component | Stack | Responsibility |
|---|---|---|
| [Web client](web/) | React, TypeScript, Vite, Tailwind CSS | Manages keys, encrypts messages and renders conversations |
| [API](server/) | Node.js, Fastify, WebSocket | Handles sessions, membership, message delivery and room tokens |
| Storage | SQLite | Stores encrypted messages, wrapped keys and account metadata |
| [Media](livekit/) | LiveKit, WebRTC | Routes encrypted audio, video and screen tracks to participants |
| [Web proxy](web/nginx.conf) | nginx | Serves the client and proxies API, WebSocket and LiveKit signaling |

## Message flow

When Alice sends a channel message, her browser encrypts it before sending it over WebSocket.
Bob’s browser checks the participant MAC together with the server-recorded sender and decrypts it locally. The MAC key is shared by conversation members, so a malicious server colluding with one member can forge attribution to another.

```mermaid
sequenceDiagram
    participant A as Alice
    participant S as Server
    participant B as Bob
    A->>A: Encrypt and MAC
    A->>S: Ciphertext, nonce, MAC and routing data
    S->>S: Check membership and store encrypted message
    S->>B: Relay encrypted message
    B->>B: Verify participant MAC and decrypt
```

Voice and video take a separate path. The API issues a room token.
LiveKit forwards encrypted media tracks to subscribed participants.
The receiving clients decrypt the frames for playback.

## Protocol deep dive

The security layers above are fully specified — every construction below is
implemented, tested and documented in the linked design documents.

**Message layer (v5).** Per-sender DH ratchet: `chain = H(epoch_key ‖ sender_id)`
advances one step per message (`root_i = H(root_{i-1} ‖ "step")`,
`msg_key_i = H(root_i ‖ "msg")`). A participant MAC replaces sender
signatures:

```text
step_mac_key = BLAKE2b("postacim/msg-mac/v5" ‖ epoch_key ‖ sender_id ‖ device_id ‖ step)
MAC          = BLAKE2b(step_mac_key, version ‖ channel ‖ scope ‖ sender_id ‖
                       device_id ‖ step ‖ dh_header ‖ aad ‖ ciphertext)
```

Every field is length-delimited. The MAC key is RAM-only, follows the
skipped-key cache lifetime and is never persisted. Out-of-order delivery is
covered by a bounded per-sender skipped-key cache (100 keys / sender / step,
24 h TTL).

**Post-quantum epochs.** Epoch keys combine X25519 and ML-KEM-768 with a
domain-separated dual-input KDF:

```text
epoch_key = BLAKE2b("postacim/epoch-kdf/v5", X25519_out ‖ ML-KEM768_shared ‖
                    channel_id ‖ epoch ‖ device bindings)
```

Each epoch rekey encapsulates the PQ secret once per member device
(1088 B ML-KEM-768 ciphertexts in an opaque relay map); a coverage guard
falls back to DH-only when any device lacks PQ keys. Measured on Node 22:
encaps/decaps **p95 < 0.75 ms**, package overhead 16 KB.

**Device provisioning.** `device_secret` (random 32 B) is sealed under a
transfer KEK derived from `X25519(primary_priv, joinee_ephemeral)` and
opened only by the joinee. Domain-separated derivations split it into the
blob KEK, a separate Ed25519 device-auth keypair and the PQ secret. Primary
approval is an Ed25519 signature over a versioned transcript that binds the
entire provision envelope.

**Key transparency.** RFC 6962: `leaf = SHA-256(0x00 ‖ entry_hash)`,
`node = SHA-256(0x01 ‖ left ‖ right)`. Clients verify inclusion proofs for
every bootstrap key, consistency proofs between observed roots (TOFU), and
an Ed25519 checkpoint cosigned by CI and published out-of-band on GitHub —
closing first-connection MITM for fresh accounts even against a hacked
server.

**Encrypted backups.** Argon2id (19 MiB, t = 2) derives domain-separated
encryption and MAC subkeys. The identity private key is additionally
re-wrapped under an archive-derived key so offline fresh-register restore
works without the original session.

Full specifications: [v5 message MAC](docs/faz5-v5-design.md) ·
[key transparency](docs/key-transparency-design.md) ·
[backup archive](docs/backup-design.md) ·
[multi-device](docs/faz7-multidevice-design.md) ·
[DH ratchet](docs/faz5-dh-ratchet-design.md).

## Security FAQ

**Can the server read my messages?** No. Messages, attachments, calls and screen share are encrypted on your device; the server relays opaque ciphertext and only sees routing metadata — who talks to whom, when, how large. The invariant is enforced by tests that scan every request and database row for plaintext.

**What happens if the server is hacked?** Message content stays encrypted. For a fresh account, the CI-signed key-transparency checkpoint is verified out-of-band, so a swapped key on first connection fails closed. For existing accounts, consistency proofs against your last observed root detect rollback and key substitution. Live sessions and metadata remain exposed until the attacker is evicted.

**What if my device is stolen?** Sessions are device-bound: revoking the device in Settings kills its sessions and live connections immediately. Channels managed by your staff account are rekeyed; owners refresh channels in other communities, and DM history remains on this device. Local secrets are wrapped under the device lock when your browser supports WebAuthn PRF.

**What if the operator turns evil?** Message content is still unreadable. The operator sees the social graph and can serve malicious JavaScript to active sessions — the structural limit of web delivery. The desktop client pins its bundle to remove that surface.

**Are old messages post-quantum safe?** New epochs mix ML-KEM-768 with classical DH. Historical messages encrypted before this release remain classical-only — re-encrypting history is not possible by design.

**Can you prove I sent a message?** No — that is deliberate. New messages verify with conversation-shared MAC key material plus the server's recorded sender, so a captured ciphertext is not third-party proof of authorship; a malicious server colluding with a member can forge a valid MAC and attribution to another member.

**Where is the proof this works?** 730+ tests including per-field fault injection, seeded bit-flip fuzzing and RFC 6962 cross-verification; design documents for every layer; and an independent cryptographic audit is the next step — see [SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).

## Cryptography

| Operation | Mechanism | Role |
|---|---|---|
| Password derivation | Argon2id | Derives separate authentication and key wrapping material |
| Device identity | X25519 and Ed25519 | Separates key agreement from signing |
| Channel access | Sealed boxes | Wraps a channel key for each authorized member |
| Message encryption | XChaCha20-Poly1305 | Authenticates the ciphertext together with the conversation context and key version |
| Participant verification | Group MAC in v5; Ed25519 v4 history | MAC preserves deniability; Ed25519 remains for v4 history, voice attest and safety numbers |
| Post-quantum epoch | ML-KEM-768 hybrid | Combined with classical DH during epoch setup using a domain-separated KDF; PQ is not carried in every message |
| Message keys | Per-sender ratchet and X25519 | Derives distinct keys as the conversation advances |
| Media encryption | SFrame | Protects audio, camera and screen frames before forwarding |
| Key transparency | RFC 6962 Merkle log, inclusion/consistency proofs and CI-cosigned checkpoint | Clients verify key history, TOFU progression and signed out-of-band roots; operator-controlled server and repository still share one trust boundary |
| Registration lock | Argon2id PIN verifier | Optional PIN gates account deletion; kept outside all key derivation; recovery words reset it |
| Encrypted backup | Client-side `.pgvbackup` | Exports identity and wrapped keys only; fresh-register restore carries identity, not channel history or server channel membership |

**What changes when a member leaves?** The remaining members receive a new channel key.
Messages sent after rotation use the new key. Rotation cannot take back old keys or copies of previous messages.

See the [protocol details](docs/guide.md#cryptography) for key versions, message padding and device linking.

## Privacy and security

The server can see metadata such as membership, message timing and expiry. A compromised device or modified web client can expose plaintext. Expiry cannot erase copies saved by recipients.

Traffic-shaping mitigations reduce, but do not remove, this visibility. Message and attachment ciphertext use size buckets, general presence updates are coalesced into 60-second windows while voice presence stays real-time, typing indicators use debounce, and message delay is an optional profile up to 1 or 5 seconds. The server still sees social graph, membership and roles, TTL columns, voice-room metadata, and the separately identifiable noise endpoint.

### Trust boundaries

- **Web client.** The host supplies the JavaScript that handles plaintext. Compare the deployed bundle with the [release manifest](docs/guide.md#verifying-js-integrity-release-manifest) from an independent source.
- **Key history.** Clients can spot conflicting records when they compare them. A server may delay or block those comparisons.
- **Network.** HTTPS protects the connection to the host. End-to-end encryption does not conceal IP addresses or all traffic patterns.
- **Delivery.** The service can delay, reorder or drop messages even when their contents remain encrypted.

- [Privacy policy](PRIVACY.en.md) · [Threat model](docs/guide.md#threat-model-and-known-limits) · [Security review material](docs/SECURITY-REVIEW.md)
- [Security policy](docs/SECURITY.md) · [incident response](docs/INCIDENT-RESPONSE.md) · [operator OPSEC checklist](docs/OPSEC-CHECKLIST.md) · [secure deployment profile](deploy/secure-profile.md). Keep sensitive details out of public issues.

### Security and privacy status

Operators should follow the [secure deployment profile](deploy/secure-profile.md), [security policy](docs/SECURITY.md), [incident response playbook](docs/INCIDENT-RESPONSE.md), and [OPSEC checklist](docs/OPSEC-CHECKLIST.md). Messages, attachments, and LiveKit media use client-side end-to-end encryption. Encrypted client-side backups protect identity and wrapped keys when browser storage or a device is lost. Keep backup file and passphrase separate. Fresh-register restore carries identity only, not channel history or channel membership. The server still sees routing metadata, timing, account identifiers, and encrypted sizes. Browser private keys are opened locally from encrypted blobs. Linked-device secret persistence depends on WebAuthn PRF support. Production deployments must use `docker-compose.tls.yml` or an equivalent HTTPS reverse proxy, set strong `LIVEKIT_SECRET` values, and keep API/SFU ports off the public interface. Voice sessions use short-lived tokens and stop on key rotation or membership removal. Verify released web bundles against the independently published integrity manifest. For host-level database and backup encryption, follow the [disk encryption guide](deploy/disk-encryption.md). See the [security roadmap](SECURITY-ROADMAP.md) and [threat model](docs/guide.md#threat-model-and-known-limits) before operating a public instance.

## Development

Use Node.js 22 and npm. Run the same checks as CI from the repository root.

```bash
npm ci
npm -w server run build
test -f server/dist/index.js
npx -w web tsc -p tsconfig.json --noEmit
npm test
```

### Running focused tests

The suite includes client cryptography tests and server integration tests with temporary databases.
For a smaller change, run the tests for the affected behavior first.

```bash
npx vitest run server/test/auth.test.ts
npx vitest run server/test/devices.test.ts
npx vitest run server/test/attachments.test.ts
```

## Contributing

For local development, run the API and Vite in separate terminals as described in the contribution guide.
Include reproduction steps for fixes and describe how you tested your change.

[Development and contributions](CONTRIBUTING.md) · [Architecture](ARCHITECTURE.md) · [Code of conduct](CODE_OF_CONDUCT.md) (Turkish)

## License

[AGPL-3.0-or-later](LICENSE). If you modify the software, offer users who interact with your version over a network access to its corresponding source code free of charge.
