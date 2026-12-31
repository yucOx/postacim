# PQ window rekey

## Scope

The scheduler rotates ordinary channel keys. ML-KEM-768 remains experimental and contributes nothing to production epochs.

The scheduler checks these thresholds on successful sends. Only community channels managed by the sender can rotate automatically.

- one hour has elapsed since epoch establishment
- 100 successfully sent messages have consumed the window

The scheduler calls the existing rekey path. The client sends signed key wraps without a PQ ciphertext map.

## PCS boundary

| Layer | Current behavior | Window behavior |
|---|---|---|
| Classical DH | Per-sender message key derivation | unchanged |
| PQ contribution | None | None |
| Historical v3/v4 messages | Classical-only | unchanged |
| Per-message PQ | Not implemented | explicitly out of scope |

Window rotation provides no post-quantum protection.

## Trigger and failure behavior

Message count is local to channel identity. Successful message submission increments count. A failed submission does not. Time is measured from locally observed epoch establishment. An in-flight guard makes duplicate triggers one request per channel.

Existing server rekey authorization and broadcast paths remain in force. A failed rekey never silently falls back to an older epoch. Existing warning/synchronization behavior is used. Devices that miss a window continue through the existing bootstrap/rejoin epoch synchronization path. No special offline protocol is added here.

## W2 compromise-triggered rekey

W2 adds an immediate force path. The window threshold is bypassed when an existing security band emits a compromise signal:

| Signal | Scope passed to force path | Behavior |
|---|---|---|
| verified identity change | channels containing peer, DM/GDM with peer | immediate rekey request |
| key-log fork warning | all known channels | immediate rekey request |
| rejected `dh_update` | reported channel | immediate rekey request |
| key-log/TOFU/checkpoint mismatch | all known channels | immediate rekey request |

The same per-channel in-flight gate is reused. Duplicate identity changes remain suppressed by `SecurityStore` de-duplication. Force requests do not alter message counters. Existing server-side rekey authorization remains unchanged, so unsupported DM/GDM sender-triggered rotation still raises the current warning and requires the follow-up server contract.

The current tree exposes a generic rotate endpoint for staff-owned community channels. DM and GDM routes expose membership-change rekeys, but no generic sender-triggered rotate endpoint. The scheduler therefore raises the existing rekey-required warning for those windows instead of inventing a new endpoint or silently claiming a PQ rekey occurred. A follow-up server contract is required before automatic DM/GDM window rotation can be enabled.

## PQ-less devices

All production clients use the same classical key path, even when bootstrap advertises experimental device keys.

## Cost

The experimental module produces 1088-byte ML-KEM-768 ciphertexts. Production requests incur no encapsulation or ciphertext overhead.

## Research boundary

Per-window rekey is a bounded engineering step. Per-message PQ requires a separate protocol design for KEM ratchets, skipped state, out-of-order delivery, replay handling, migration, and independent review.

Signal’s Sparse Post-Quantum Ratchet (SPQR) is a separate protocol. Postacim does not implement it.
