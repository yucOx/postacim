import { b64, unb64 } from './bytes';
import { sodium } from './sodium';

const SCHEMA_VERSION = 2;
const KEY_STORE = 'pgv.metadata.mac.v1';
const enc = new TextEncoder();

/** MAC anahtarı KALICI saklanır — RAM-only anahtar her reload'da tüm pinleri
 *  siler ve TOFU korumasını fiilen iptal eder. Dürüst sınır: anahtar veriyle
 *  aynı depoda; bütünlük koruması sıradan bozulma/rollback/eski-şema
 *  yazımlarını yakalar, depoya bilinçli yazan kararlı saldırganı yakalamaz —
 *  o sınırdaki koruma E2EE + fail-closed temizlemedir. */
function key(): Uint8Array {
  try {
    const raw = localStorage.getItem(KEY_STORE);
    if (raw) {
      const k = unb64(raw);
      if (k.length === 32) return k;
    }
  } catch { /* storage disabled */ }
  const k = sodium.randombytes_buf(32);
  try { localStorage.setItem(KEY_STORE, b64(k)); } catch { /* storage disabled */ }
  return k;
}

function canonical(payload: unknown): string {
  return JSON.stringify({ v: SCHEMA_VERSION, payload });
}

export function sealMetadata<T>(payload: T): string {
  const body = canonical(payload);
  const mac = sodium.crypto_generichash(32, enc.encode(body), key());
  return JSON.stringify({ v: SCHEMA_VERSION, payload, mac: b64(mac) });
}

/** Returns null for legacy, malformed, or tampered metadata and removes it. */
export function openMetadata<T>(raw: string | null, clear: () => void): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; payload?: T; mac?: string };
    if (parsed.v !== SCHEMA_VERSION || typeof parsed.mac !== 'string' || !('payload' in parsed)) {
      clear();
      return null;
    }
    const expected = sodium.crypto_generichash(32, enc.encode(canonical(parsed.payload)), key());
    const actual = unb64(parsed.mac);
    if (actual.length !== expected.length || !sodium.memcmp(actual, expected)) {
      clear();
      return null;
    }
    return parsed.payload ?? null;
  } catch {
    clear();
    return null;
  }
}

/** Test isolation only: drops the persisted MAC key so sealed records fail. */
export function resetMetadataIntegrityKey(): void {
  try { localStorage.removeItem(KEY_STORE); } catch { /* storage disabled */ }
}
