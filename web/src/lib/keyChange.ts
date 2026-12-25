import type { KeyLogEntry } from './keytransparency';

export interface PinnedPeer {
  signPublicKey: string | null;
  verified: boolean;
}

export interface IdentityChange {
  userId: string;
  old: string;
  new: string;
}

export function detectIdentityChanges(
  entries: Pick<KeyLogEntry, 'user_id' | 'sign_public_key'>[],
  pinnedPeers: Record<string, PinnedPeer>,
): IdentityChange[] {
  const latest = new Map<string, string>();
  for (const entry of entries) if (entry.sign_public_key) latest.set(entry.user_id, entry.sign_public_key);
  const out: IdentityChange[] = [];
  for (const [userId, peer] of Object.entries(pinnedPeers)) {
    const current = latest.get(userId);
    if (peer.verified && peer.signPublicKey && current && current !== peer.signPublicKey) {
      out.push({ userId, old: peer.signPublicKey, new: current });
    }
  }
  return out;
}

export function identityChangeKey(change: IdentityChange): string {
  return `${change.userId}:${change.old}:${change.new}`;
}

export function dedupeIdentityChanges(
  existing: ReadonlySet<string>,
  changes: IdentityChange[],
): { fresh: IdentityChange[]; keys: Set<string> } {
  const keys = new Set(existing);
  const fresh: IdentityChange[] = [];
  for (const change of changes) {
    const key = identityChangeKey(change);
    if (keys.has(key)) continue;
    keys.add(key);
    fresh.push(change);
  }
  return { fresh, keys };
}

export function shouldHoldOfflineMessage(peerId: string, changedPeers: ReadonlySet<string>): boolean {
  return changedPeers.has(peerId);
}

export function shouldBlockIdentityCall(peerId: string, changedPeers: ReadonlySet<string>): boolean {
  return changedPeers.has(peerId);
}

const STORAGE_KEY = 'postacim.identity-key-pins.v1';

function readPins(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch { return {}; }
}

function writePins(pins: Record<string, string>): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(pins)); } catch { /* state remains fail-closed in SecurityStore */ }
}

export function acceptIdentityChange(userId: string, newSignPublicKey: string): void {
  const pins = readPins();
  pins[userId] = newSignPublicKey;
  writePins(pins);
}

/** Record first verified key. Later boots compare against this saved baseline. */
export function observeVerifiedIdentityKeys(
  entries: Pick<KeyLogEntry, 'user_id' | 'sign_public_key'>[],
  verifiedUserIds: ReadonlySet<string>,
): IdentityChange[] {
  const latest = new Map<string, string>();
  const first = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.sign_public_key || !verifiedUserIds.has(entry.user_id)) continue;
    first.set(entry.user_id, first.get(entry.user_id) ?? entry.sign_public_key);
    latest.set(entry.user_id, entry.sign_public_key);
  }
  const pins = readPins();
  const pinnedPeers: Record<string, PinnedPeer> = {};
  for (const [userId, signPublicKey] of latest) {
    if (pins[userId] === undefined) pins[userId] = first.get(userId) ?? signPublicKey;
    pinnedPeers[userId] = { signPublicKey: pins[userId]!, verified: true };
  }
  writePins(pins);
  return detectIdentityChanges(entries, pinnedPeers);
}
