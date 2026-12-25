// keypins — TOFU pin + doğrulanmış durum makinesi: pin new/same/changed akışı,
// kalıcı verified işareti ('pgv_verified') ve interstitial guard koşulu
// (verifiedKeyChanged). Guard'ın durum geçişleri:
//   pinned + doğrulanmamış + anahtar değişti  → balon (engel YOK)
//   pinned + doğrulanmış   + anahtar aynı     → serbest
//   pinned + doğrulanmış   + anahtar değişti  → KİLİT (yeniden doğrulama zorunlu)
//   yeniden güven (pinKey) sonrası            → serbest
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkPin, ensurePinned, isVerified, pinKey, resetKeypinStorageStatus, setVerified, verifiedKeyChanged } from './keypins';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const U = 'user-pin';
const K1 = 'key-bir-b64';
const K2 = 'key-iki-b64';

beforeEach(() => {
  store.clear();
  resetKeypinStorageStatus();
});

describe('TOFU pin', () => {
  it('ilk görme new döner ve ensurePinned otomatik pinler', () => {
    expect(checkPin(U, K1)).toBe('new');
    expect(ensurePinned(U, K1)).toBe('new');
    // ikinci bakış artık same — pin sessizce atıldı
    expect(checkPin(U, K1)).toBe('same');
    expect(ensurePinned(U, K1)).toBe('same');
  });

  it("değişen anahtar changed döner ve pin'i ezmez", () => {
    ensurePinned(U, K1);
    expect(ensurePinned(U, K2)).toBe('changed');
    // pin hâlâ eski anahtarda — yalnız açık pinKey ile ezilir
    expect(checkPin(U, K1)).toBe('same');
    pinKey(U, K2);
    expect(checkPin(U, K2)).toBe('same');
  });
});

describe('doğrulanmış durum', () => {
  it('varsayılan olarak doğrulanmamış', () => {
    expect(isVerified(U)).toBe(false);
  });

  it('setVerified kalıcı işaret bırakır ve geri alabilir', () => {
    setVerified(U, true);
    expect(isVerified(U)).toBe(true);
    setVerified(U, false);
    expect(isVerified(U)).toBe(false);
  });

  it('işaret pgv_verified anahtarında ayrı depoda tutulur', () => {
    setVerified(U, true);
    expect(store.get('pgv_verified')).toBe(JSON.stringify({ [U]: true }));
    // pin store ile karışmaz
    expect(store.has('postacim.keypins.v1')).toBe(false);
  });
});

describe('interstitial guard — verifiedKeyChanged', () => {
  it('doğrulanmamış peerde anahtar değişse bile engel yok (yalnız balon)', () => {
    ensurePinned(U, K1);
    expect(verifiedKeyChanged(U, K2)).toBe(false);
  });

  it('doğrulanmış peerde aynı anahtar engel değildir', () => {
    ensurePinned(U, K1);
    setVerified(U, true);
    expect(verifiedKeyChanged(U, K1)).toBe(false);
  });

  it('doğrulanmış peerde değişen anahtar gönderimi engeller', () => {
    ensurePinned(U, K1);
    setVerified(U, true);
    expect(verifiedKeyChanged(U, K2)).toBe(true);
  });

  it('storage yazımı/okuması başarısızsa doğrulanmış gönderim fail-closed olur', () => {
    setVerified(U, true);
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('storage disabled'); },
      setItem: () => { throw new Error('storage disabled'); },
      removeItem: () => { throw new Error('storage disabled'); },
    });
    expect(verifiedKeyChanged(U, K1)).toBe(true);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    resetKeypinStorageStatus();
  });

  it('yeniden güven (pin) sonrası engel kalkar — doğrulama işareti korunur', () => {
    ensurePinned(U, K1);
    setVerified(U, true);
    expect(verifiedKeyChanged(U, K2)).toBe(true);
    // onTrust akışı: pin yeni anahtara atılır, işaret kalır
    pinKey(U, K2);
    expect(verifiedKeyChanged(U, K2)).toBe(false);
    expect(isVerified(U)).toBe(true);
  });

  it('doğrulanmış peer anahtarı bilinmiyorsa fail-closed engel vardır', () => {
    ensurePinned(U, K1);
    setVerified(U, true);
    expect(verifiedKeyChanged(U, undefined)).toBe(true);
  });
});
