// Anahtar defteri zincir doğrulaması — saf fonksiyonlar: geçerli zincir kabul,
// kopuk prev_hash / yanlış entry_hash / id atlama / head çelişkisi reddedilir.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merkleRoot, verifyMerklePrefixConsistency } from '../crypto/keyTransparency';
import {
  GENESIS_HASH,
  checkOwnEntry,
  entryHash,
  headFingerprint,
  verifyAgainstCheckpoint,
  verifyChain,
  type KeyLogEntry,
} from './keytransparency';

afterEach(() => vi.unstubAllGlobals());

const keyOf = (i: number): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  bytes[0] = i; // deterministik görünüm değil — sadece b64 üret
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/** n satırlık geçerli zincir; userIds[i]/keys[i] ayarlanabilir */
async function makeChain(
  n: number,
  opts: { userIds?: string[]; keys?: string[]; signs?: (string | null)[] } = {},
): Promise<KeyLogEntry[]> {
  const out: KeyLogEntry[] = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < n; i++) {
    const userId = opts.userIds?.[i] ?? `user-${i}`;
    const publicKey = opts.keys?.[i] ?? keyOf(i);
    const sign = opts.signs?.[i] ?? null;
    const hash = await entryHash(prev, userId, publicKey, sign);
    out.push({
      id: i + 1,
      user_id: userId,
      public_key: publicKey,
      sign_public_key: sign,
      prev_hash: prev,
      entry_hash: hash,
      created_at: 0,
    });
    prev = hash;
  }
  return out;
}

describe('verifyChain', () => {
  it('matches server entry_hash byte recipe', async () => {
    const prev = 'ab'.repeat(32);
    const expected = await new Promise<string>((resolve) => {
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${prev}\x00alice\x00key\x00sign`)).then((d) => {
        resolve(Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join(''));
      });
    });
    expect(await entryHash(prev, 'alice', 'key', 'sign')).toBe(expected);
  });
  it('geçerli zincir kabul edilir, head son kayıttır', async () => {
    const chain = await makeChain(3);
    const r = await verifyChain(chain, null);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.head).toEqual({ id: 3, entry_hash: chain[2]!.entry_hash });
  });

  it('kopuk prev_hash reddedilir', async () => {
    const chain = await makeChain(3);
    chain[1]!.prev_hash = GENESIS_HASH; // 1'in ucu 0'a bitişik olamaz
    expect((await verifyChain(chain, null)).ok).toBe(false);
  });

  it("yanlış entry_hash reddedilir", async () => {
    const chain = await makeChain(3);
    chain[1]!.entry_hash = 'f'.repeat(64);
    expect((await verifyChain(chain, null)).ok).toBe(false);
  });

  it('id atlama reddedilir', async () => {
    const chain = await makeChain(3);
    chain.splice(1, 1); // 2 numaralı kayıt yok — 3 doğrudan 1'e bağlanamaz
    expect((await verifyChain(chain, null)).ok).toBe(false);
  });

  it('başlangıcı 1 olmayan defter reddedilir', async () => {
    const chain = await makeChain(2, { userIds: ['x', 'y'] });
    chain[0]!.id = 5;
    chain[1]!.id = 6;
    // prev_hash hâlâ tutarlı ama id'ler 1'den başlamıyor
    expect((await verifyChain(chain, null)).ok).toBe(false);
  });

  it('bilinen head ile aynı hash → kabul', async () => {
    const chain = await makeChain(3);
    const r = await verifyChain(chain, { id: 2, entry_hash: chain[1]!.entry_hash });
    expect(r.ok).toBe(true);
  });

  it('aynı id’de farklı head hash → reddedilir ve staleStored işaretlenir (checkpoint-öncesi dönem sinyali)', async () => {
    const chain = await makeChain(3);
    const r = await verifyChain(chain, { id: 2, entry_hash: 'f'.repeat(64) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.staleStored).toBe(true);
    // rewind (id ileride) staleStored DEĞİL — checkpoint ile bile hizalanmaz
    const rew = await verifyChain(chain, { id: 9, entry_hash: '0'.repeat(64) });
    expect(rew.ok).toBe(false);
    if (!rew.ok) expect(rew.staleStored).toBeFalsy();
  });

  it('bilinen head defterin önündeyse → geri alınmış, reddedilir', async () => {
    const chain = await makeChain(3);
    const r = await verifyChain(chain, { id: 9, entry_hash: '0'.repeat(64) });
    expect(r.ok).toBe(false);
  });

  it('imza anahtarlı kayıtlar genişletilmiş formülle doğrulanır', async () => {
    const chain = await makeChain(2, { signs: [keyOf(50), null] });
    expect((await verifyChain(chain, null)).ok).toBe(true);
  });

  it('imza anahtarı sonradan değiştirilen kayıt reddedilir', async () => {
    const chain = await makeChain(2, { signs: [keyOf(50), null] });
    chain[0]!.sign_public_key = keyOf(51); // hash girdisi artık uyuşmaz
    expect((await verifyChain(chain, null)).ok).toBe(false);
  });
});

describe('checkOwnEntry', () => {
  const myKey = keyOf(99);

  it('K4: legacy null signing key matches today’s identity, but a different public key does not', async () => {
    const sign = keyOf(97);
    const legacy = await makeChain(1, { userIds: ['me'], keys: [myKey], signs: [null] });
    expect(checkOwnEntry(legacy, 'me', myKey, sign)).toBe('match');
    expect(checkOwnEntry(legacy, 'me', keyOf(98), sign)).toBe('mismatch');
    const upgraded = await makeChain(2, { userIds: ['me', 'me'], keys: [myKey, myKey], signs: [null, sign] });
    expect(checkOwnEntry(upgraded, 'me', myKey, sign)).toBe('match');
  });

  it('kendi satırı eldeki key ile aynıysa match', async () => {
    const chain = await makeChain(3, { userIds: ['a', 'b', 'me'], keys: [keyOf(1), keyOf(2), myKey] });
    expect(checkOwnEntry(chain, 'me', myKey)).toBe('match');
  });

  it('kendi satırı başka key’se mismatch', async () => {
    const chain = await makeChain(3, { userIds: ['a', 'b', 'me'], keys: [keyOf(1), keyOf(2), myKey] });
    expect(checkOwnEntry(chain, 'me', keyOf(98))).toBe('mismatch');
  });

  it('kayıt yoksa missing', async () => {
    const chain = await makeChain(3);
    expect(checkOwnEntry(chain, 'me', myKey)).toBe('missing');
  });

  it('birden çok satır varsa en günceli sayılır (key değişimi)', async () => {
    const oldKey = keyOf(10);
    const newKey = keyOf(11);
    const chain = await makeChain(3, { userIds: ['me', 'b', 'me'], keys: [oldKey, keyOf(2), newKey] });
    expect(checkOwnEntry(chain, 'me', newKey)).toBe('mismatch');
    expect(checkOwnEntry(chain, 'me', oldKey)).toBe('mismatch');
  });
  it('fake sign row and fake X25519 then restore both mismatch', async () => {
    const real = keyOf(20);
    const sign = keyOf(21);
    const fakeSign = keyOf(22);
    const appended = await makeChain(2, { userIds: ['me', 'me'], keys: [real, real], signs: [sign, fakeSign] });
    expect(checkOwnEntry(appended, 'me', real, sign)).toBe('mismatch');
    const restored = await makeChain(3, { userIds: ['me', 'me', 'me'], keys: [real, keyOf(23), real], signs: [sign, sign, sign] });
    expect(checkOwnEntry(restored, 'me', real, sign)).toBe('mismatch');
  });
});

describe('headFingerprint', () => {
  it('entry_hash’in ilk 16 hex’i 4’lü gruplanır', () => {
    const fp = headFingerprint({ id: 7, entry_hash: '0123456789abcdef' + 'f'.repeat(48) });
    expect(fp).toBe('0123 4567 89ab cdef');
  });
});

describe('checkpoint failure states', () => {
  it('an unreachable checkpoint is unverified, not an alarm', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await verifyAgainstCheckpoint([])).toEqual({ ok: true, independent: false });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    expect(await verifyAgainstCheckpoint([])).toEqual({ ok: true, independent: false });
  });
  it('an unsigned checkpoint is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ tree_size: 1, root: '0'.repeat(64), timestamp: Date.now(), server: 'x' }), { status: 200 })));
    expect((await verifyAgainstCheckpoint([])).ok).toBe(false);
  });
  it('prefix root detects tampering', async () => {
    const chain = await makeChain(3);
    expect(await verifyMerklePrefixConsistency(chain.map((e) => e.entry_hash), 2, await merkleRoot(chain.slice(0, 2).map((e) => e.entry_hash)))).toBe(true);
    expect(await verifyMerklePrefixConsistency(chain.map((e) => e.entry_hash).map((h, i) => i === 1 ? 'f'.repeat(64) : h), 2, await merkleRoot(chain.slice(0, 2).map((e) => e.entry_hash)))).toBe(false);
  });
});
