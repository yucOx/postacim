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
  encryptionKey?: string;
  encryptionOnly?: boolean;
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
    if (!peer.verified) continue;
    const encryption = latestEncryption.get(userId);
    const changed = peer.publicKey && encryption && encryption !== peer.publicKey;
    if (peer.signPublicKey && current && current !== peer.signPublicKey) {
      out.push({ userId, old: peer.signPublicKey, new: current, ...(changed && { encryptionKey: encryption }) });
    } else if (changed) {
      out.push({ userId, old: peer.publicKey!, new: encryption, encryptionKey: encryption, encryptionOnly: true });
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
const ENCRYPTION_STORAGE = 'postacim.identity-encryption-pins.v1';
const APPROVED_SIGN_STORAGE = 'postacim.approved-sign-keys.v1';
const DISMISSED_SIGN_STORAGE = 'postacim.dismissed-sign-keys.v1';

function readPins(storage = STORAGE_KEY): Record<string, string> {
  try {
    const raw = localStorage.getItem(storage);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch { return {}; }
}

function writePins(pins: Record<string, string>, storage = STORAGE_KEY): void {
  try { localStorage.setItem(storage, JSON.stringify(pins)); } catch { /* state remains fail-closed in SecurityStore */ }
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

export function acceptIdentityChange(change: IdentityChange): void {
  if (change.encryptionKey) {
    const pins = readPins(ENCRYPTION_STORAGE);
    pins[change.userId] = change.encryptionKey;
    writePins(pins, ENCRYPTION_STORAGE);
  }
  if (!change.encryptionOnly) {
    const pins = readPins();
    pins[change.userId] = change.new;
    writePins(pins);
  }
}

/** Record first verified key. Later boots compare against this saved baseline. */
export function observeVerifiedIdentityKeys(
  entries: IdentityEntry[],
  verifiedUserIds: ReadonlySet<string>,
): IdentityChange[] {
  const pins = readPins();
  const encryption = readPins(ENCRYPTION_STORAGE);
  const pinnedPeers: Record<string, PinnedPeer> = {};
  for (const { user_id, sign_public_key, public_key } of entries) {
    if (!verifiedUserIds.has(user_id)) continue;
    if (sign_public_key) pins[user_id] ??= sign_public_key;
    if (public_key) encryption[user_id] ??= public_key;
    pinnedPeers[user_id] = { signPublicKey: pins[user_id] ?? null, verified: true, publicKey: encryption[user_id] };
  }
  writePins(pins);
  writePins(encryption, ENCRYPTION_STORAGE);
  return detectIdentityChanges(entries, pinnedPeers);
}
