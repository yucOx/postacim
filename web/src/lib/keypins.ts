// TOFU (trust-on-first-use) pin store: remembers the first X25519 public key
// seen per user in localStorage so a malicious server swapping a key later is
// detectable. First-seen keys are stored automatically; a CHANGED key is never
// overwritten silently — the UI must call pinKey() only after the user
// explicitly accepts the new key.

const STORAGE_KEY = 'postacim.keypins.v1';
let pinStorageFailed = false;

type PinMap = Record<string, string>; // userId -> base64 public key

function load(): PinMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PinMap) : {};
  } catch {
    // corrupt JSON or blocked storage — degrade to "nothing pinned"
    pinStorageFailed = true;
    return {};
  }
}

function save(pins: PinMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pins));
  } catch {
    // private mode / quota exceeded — pinning fails closed for verified peers
    pinStorageFailed = true;
  }
}

export type PinStatus = 'new' | 'same' | 'changed';

/** pure check — does not touch storage; 'changed' means pinned key differs */
export function checkPin(userId: string, publicKeyB64: string): PinStatus {
  const pinned = load()[userId];
  if (pinned === undefined) return 'new';
  return pinned === publicKeyB64 ? 'same' : 'changed';
}

/** Return key currently in use for user, if one has been pinned. */
export function getPinnedKey(userId: string): string | undefined {
  return load()[userId];
}

/** store/overwrite a pin. For a 'changed' key, call only after explicit user consent. */
export function pinKey(userId: string, publicKeyB64: string): void {
  const pins = load();
  pins[userId] = publicKeyB64;
  save(pins);
}

/** TOFU helper for list rendering: auto-pins first sighting, flags changes */
export function ensurePinned(userId: string, publicKeyB64: string): PinStatus {
  const status = checkPin(userId, publicKeyB64);
  if (status === 'new') pinKey(userId, publicKeyB64);
  return status;
}

// ── Doğrulanmış durum (Signal deseni) ─────────────────────────────────────
// Kullanıcı parmak izini bant dışı (yüz yüze / sesli) karşılaştırmayla onayladıysa
// peer bu cihazda kalıcı "doğrulandı" işareti alır. İşaretli bir peer'in anahtarı
// sonradan değişirse sessiz geçiş YOKTUR: yazışma yeniden doğrulamaya dek kilitlenir
// (interstitial). İşaretsiz peer'lerde yalnız bilgi balonu basılır. Anahtarın kendisi
// pin store'da ayrı tutulur — burada yalnızca işaret saklanır.

const VERIFIED_STORAGE_KEY = 'pgv_verified';
let verifiedStorageFailed = false;

type VerifiedMap = Record<string, true>;

function loadVerified(): VerifiedMap {
  try {
    const raw = localStorage.getItem(VERIFIED_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as VerifiedMap) : {};
  } catch {
    // bozuk JSON / engellenen depo — "hiç doğrulanmamış" olarak bozul
    verifiedStorageFailed = true;
    return {};
  }
}

/** peer'in parmak izi bu cihazda bant dışı doğrulandı mı? */
export function isVerified(userId: string): boolean {
  return loadVerified()[userId] === true;
}

/** doğrulama işaretini aç/kapat — pin'den bağımsız, yalnız işareti değiştirir */
export function setVerified(userId: string, on: boolean): void {
  const verified = loadVerified();
  if (on) verified[userId] = true;
  else delete verified[userId];
  try {
    localStorage.setItem(VERIFIED_STORAGE_KEY, JSON.stringify(verified));
  } catch {
    // private mode / kota — verification fails closed for sending
    verifiedStorageFailed = true;
  }
  if (on && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('postacim:identity-reverified', { detail: { userId } }));
  }
}

/** interstitial guard'ı: doğrulanmış peer'in anahtarı değişmiş veya henüz
 *  yüklenmemişse gönderimi engeller. Ağ/storage belirsizliği fail-closed'dur. */
export function verifiedKeyChanged(userId: string, publicKeyB64: string | undefined): boolean {
  const verified = isVerified(userId);
  if (pinStorageFailed || verifiedStorageFailed) return true;
  if (!verified) return false;
  // Verified peers stay blocked while current key is unavailable. This covers
  // offline/bootstrap races and prevents a first send before key comparison.
  if (!publicKeyB64) return true;
  return checkPin(userId, publicKeyB64) === 'changed';
}

/** Test isolation and session reset hook for storage capability changes. */
export function resetKeypinStorageStatus(): void {
  pinStorageFailed = false;
  verifiedStorageFailed = false;
}

const LEGACY_ENVELOPE_STORAGE_KEY = 'postacim.legacy-key-envelopes.v1';
type LegacyEnvelopePins = Record<string, Record<string, string>>;
function loadLegacyEnvelopePins(): LegacyEnvelopePins {
  try { return JSON.parse(localStorage.getItem(LEGACY_ENVELOPE_STORAGE_KEY) ?? '{}') as LegacyEnvelopePins; } catch { return {}; }
}
/** Account-scoped TOFU baseline for unsigned wrapped keys. */
export function pinLegacyEnvelope(accountId: string, channelId: string, version: number, wrappedKey: string): 'new' | 'same' | 'changed' {
  const all = loadLegacyEnvelopePins();
  const account = all[accountId] ?? {};
  const key = `${channelId}:${version}`;
  const old = account[key];
  if (old === undefined) {
    account[key] = wrappedKey;
    all[accountId] = account;
    try { localStorage.setItem(LEGACY_ENVELOPE_STORAGE_KEY, JSON.stringify(all)); } catch { /* best effort */ }
    return 'new';
  }
  return old === wrappedKey ? 'same' : 'changed';
}
