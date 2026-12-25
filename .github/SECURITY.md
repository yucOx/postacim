# Security policy

## Reporting a vulnerability

Report privately to **security@<YOUR-DOMAIN>**. Replace placeholder before
publishing deployment information. Do not open public issues for unpatched
vulnerabilities or include secrets, recovery words, backup passphrases, or live
user data.

Include affected version/commit, deployment type, threat assumptions,
reproduction steps, impact, and a safe contact method. We acknowledge reports
when practical, coordinate a fix, and target public disclosure within **90 days**
of the initial report. We may agree a different date when a fix or downstream
coordination needs more time.

## Scope

In scope:

- `server/src/` API, authentication, sessions, device linking and revocation
- `web/src/` cryptographic verification, message/ratchet, backup and key-log paths
- WS authorization, opaque-blob invariant, release/checkpoint integrity
- deployment configuration that can expose plaintext, credentials or private keys

Out of scope:

- sealed sender, message-archive backup and Tor WebRTC media. These are roadmap-
  excluded or deferred features, not security guarantees.
- Attacks requiring an already compromised unlocked device or malicious browser
  JavaScript supplied by an operator
- A channel member copying plaintext, screenshots or previously received keys
- Global traffic-analysis resistance beyond the documented Tor, padding and
  timing limits
- Recovery of old v3/v4 ciphertext against future quantum computers
- Denial of service, spam and provider availability issues without a security
  boundary bypass

These out-of-scope items are documented limitations. They are not silently
treated as fixed by E2EE.

## Safe harbor

Good-faith testing is welcome when you use test accounts and instances, avoid
privacy violations, data destruction, persistence, service disruption and
social engineering. Stop testing and contact us when you obtain unintended
access. We will not pursue action for a report that follows this policy and
does not violate applicable law.

## Bounty

There is currently **no bounty program**. A small bounty or researcher reward
plan is intended after the first independent cryptographic review. Recognition
and coordinated disclosure remain available before that program exists.
