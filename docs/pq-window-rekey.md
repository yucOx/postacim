# PQ window rekey

## Scope

Postacim already combines classical DH and ML-KEM-768 when an epoch is established. This document narrows PQ exposure window without introducing a second message format or a per-message KEM ratchet.

A channel, GDM, or DM window is due for rekey when either condition holds:

- one hour has elapsed since epoch establishment
- 100 successfully sent messages have consumed the window

Existing rekey broadcast and opaque `pq_ciphertexts` map remain authoritative. Scheduler only calls existing rekey paths. It does not derive a new key structure, alter v5 MAC, or change offline rejoin/synchronization behavior.

## PCS boundary

| Layer | Current behavior | Window behavior |
|---|---|---|
| Classical DH | Per-message ratchet and message forward secrecy | unchanged |
| PQ contribution | Stable for current epoch | regenerated at each window rekey |
| PQ secret compromise | Affects current epoch PQ contribution | recovery interval bounded by window, after successful rekey |
| Historical v3/v4 messages | Classical-only | unchanged |
| Per-message PQ | Not implemented | explicitly out of scope |

Window rekey improves epoch-granularity PQ recovery. It is not a per-message PQ ratchet and does not claim SPQR-level semantics.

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

Existing coverage behavior remains unchanged. A partial PQ map is stripped by the server and the channel follows its established DH-only fallback. PQ-less devices are not locked out by this scheduler, but they do not receive PQ protection for that epoch.

## Cost

Each PQ-capable member receives an ML-KEM-768 ciphertext of approximately 1088 bytes in the opaque rekey map. A group with `n` devices therefore adds approximately `n × 1088` bytes before framing overhead. Rekey CPU cost uses existing encapsulation benchmarks.

## Research boundary

Per-window rekey is a bounded engineering step. Per-message PQ requires a separate protocol design for KEM ratchets, skipped state, out-of-order delivery, replay handling, migration, and independent review.

Verification update (2026-12-25, operator-performed live web check): Signal deployed the Sparse Post-Quantum Ratchet (SPQR) to production starting 2025-10-02 (signal.org/blog/spqr), with a formal analysis published at CCS 2026. Signal therefore ships PQ ratcheting at a finer granularity than this window-rekey design. Postacim stays at epoch/window granularity — per-window rekey (this document) narrows PQ exposure without new message formats; an SPQR-inspired sparse KEM ratchet is tracked as a separate backlog item behind its own design gate, since it changes crypto semantics and wire formats.
