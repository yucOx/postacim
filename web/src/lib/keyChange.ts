import type { KeyLogEntry } from './keytransparency';

export interface PinnedPeer {
  signPublicKey: string | null;
  verified: boolean;
  publicKey?: string | null;
}

export interface IdentityChange {
  userId: string;
  old: string;
  new: string;
}

type IdentityEntry = Pick<KeyLogEntry, 'user_id' | 'sign_public_key'> & { public_key?: string | null };

export function detectIdentityChanges(
  entries: IdentityEntry[],
  pinnedPeers: Record<string, PinnedPeer>,
): IdentityChange[] {
  const latest = new Map<string, string>();
  const latestEncryption = new Map<string, string>();
  for (const entry of entries) {
    if (entry.sign_public_key) latest.set(entry.user_id, entry.sign_public_key);
    if (entry.public_key) latestEncryption.set(entry.user_id, entry.public_key);
  }
  const out: IdentityChange[] = [];
  for (const [userId, peer] of Object.entries(pinnedPeers)) {
    const current = latest.get(userId);
    const encryptionChanged = peer.publicKey && latestEncryption.get(userId) && latestEncryption.get(userId) !== peer.publicKey;
    if (peer.verified && ((peer.signPublicKey && current && current !== peer.signPublicKey) || encryptionChanged)) {
      out.push({ userId, old: peer.signPublicKey ?? peer.publicKey!, new: current ?? latestEncryption.get(userId)! });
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
const APPROVED_SIGN_STORAGE = 'postacim.approved-sign-keys.v1';
const DISMISSED_SIGN_STORAGE = 'postacim.dismissed-sign-keys.v1';

function readPins(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch { return {}; }
}

function writePins(pins: Record<string, string>): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(pins)); } catch { /* state remains fail-closed in SecurityStore */ }
}

function approvedSignKeys(accountId: string): string[] {
  try { return (JSON.parse(localStorage.getItem(APPROVED_SIGN_STORAGE) ?? '{}') as Record<string, string[]>)[accountId] ?? []; } catch { return []; }
}

export function approveRecoveredSignKey(accountId: string, key: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(APPROVED_SIGN_STORAGE) ?? '{}') as Record<string, string[]>;
    all[accountId] = [...new Set([...(all[accountId] ?? []), key])];
    localStorage.setItem(APPROVED_SIGN_STORAGE, JSON.stringify(all));
  } catch { /* fail closed: approval is not persisted */ }
}

export function isApprovedRecoveredSignKey(accountId: string, key: string): boolean {
  return approvedSignKeys(accountId).includes(key);
}

export function dismissRecoveredSignKey(accountId: string, key: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(DISMISSED_SIGN_STORAGE) ?? '{}') as Record<string, string[]>;
    all[accountId] = [...new Set([...(all[accountId] ?? []), key])];
    localStorage.setItem(DISMISSED_SIGN_STORAGE, JSON.stringify(all));
  } catch { /* fail closed: warning remains */ }
}

export function isDismissedRecoveredSignKey(accountId: string, key: string): boolean {
  try { return ((JSON.parse(localStorage.getItem(DISMISSED_SIGN_STORAGE) ?? '{}') as Record<string, string[]>)[accountId] ?? []).includes(key); } catch { return false; }
}

export function recoverySignKeyAlarm(
  accountId: string,
  entries: Pick<KeyLogEntry, 'user_id' | 'sign_public_key'>[],
  currentSignKey: string,
): { alarm: boolean; changedKey?: string } {
  const own = entries.filter((e) => e.user_id === accountId && e.sign_public_key).at(-1)?.sign_public_key ?? null;
  if (!own || own === currentSignKey || isApprovedRecoveredSignKey(accountId, own)) return { alarm: false };
  return { alarm: true, changedKey: own };
}

export function acceptIdentityChange(userId: string, newSignPublicKey: string): void {
  const pins = readPins();
  pins[userId] = newSignPublicKey;
  writePins(pins);
}

/** Record first verified key. Later boots compare against this saved baseline. */
export function observeVerifiedIdentityKeys(
  entries: IdentityEntry[],
  verifiedUserIds: ReadonlySet<string>,
): IdentityChange[] {
  const latest = new Map<string, string>();
  const first = new Map<string, string>();
  const encryption = new Map<string, string>();
  for (const entry of entries) {
    if (entry.public_key) encryption.set(entry.user_id, entry.public_key);
    if (!entry.sign_public_key || !verifiedUserIds.has(entry.user_id)) continue;
    first.set(entry.user_id, first.get(entry.user_id) ?? entry.sign_public_key);
    latest.set(entry.user_id, entry.sign_public_key);
  }
  const pins = readPins();
  const pinnedPeers: Record<string, PinnedPeer> = {};
  for (const [userId, signPublicKey] of latest) {
    if (pins[userId] === undefined) pins[userId] = first.get(userId) ?? signPublicKey;
    pinnedPeers[userId] = { signPublicKey: pins[userId]!, verified: true, publicKey: encryption.get(userId) };
  }
  writePins(pins);
  return detectIdentityChanges(entries, pinnedPeers);
}
