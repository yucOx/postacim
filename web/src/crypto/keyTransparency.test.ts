import { describe, expect, it, beforeEach, vi } from 'vitest';
import { b64, fromHex, toHex } from './bytes';
import { clearKtState, canonicalCheckpoint, fetchCheckpoint, merkleRoot, saveKtState, verifyBootstrapPublicKeys, verifyCheckpointSignature, verifyConsistency, verifyHead, verifyInclusion, type MerkleCheckpoint } from './keyTransparency';
import { sodium, sodiumReady } from './sodium';

const leaves = ['00', '01', '02', '03', '04'].map((byte) => byte.repeat(32));
const roots = [
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  '7f9c9e31ac8256ca2f258583df262dbc7d6f68f2a03043d5c99a4ae5a7396ce9',
  '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
  'ba8d94b7fbcecae7b81c4c80574fe24734a6917bf9c1ecd66ff3e0c34ead4620',
  'fdea52008cdae79fa8bf806261959e23f5e11681646a2fa2bc9b5e56b32030a2',
];

beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } });
  clearKtState();
});

describe('client key transparency Merkle proofs', () => {
  it('matches RFC 6962 roots and verifies inclusion', async () => {
    expect(await merkleRoot([])).toBe(roots[0]);
    expect(await merkleRoot(leaves.slice(0, 4))).toBe(roots[4]);
    expect(await verifyInclusion(leaves[2]!, 2, 4, [
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
    ], roots[4]!)).toBe(true);
  });

  it('verifies 3 to 5 consistency and rejects tampering', async () => {
    const proof = [
      'cba8c596120bdb69debbd923d92cba948bde7c7d06a465a1bb7d98d3116038fa',
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
      '1da033bf8927ed69376d91533748494f7f5e88c20603dede2afc9bfd43d46f17',
    ];
    expect(await verifyConsistency(roots[3]!, await merkleRoot(leaves), 3, 5, proof)).toBe(true);
    expect(await verifyConsistency('f'.repeat(64), await merkleRoot(leaves), 3, 5, proof)).toBe(false);
  });

  it('uses first head as TOFU baseline and rejects same-size root changes', async () => {
    const first = { tree_size: 4, root: roots[4]! };
    expect((await verifyHead(first)).ok).toBe(true);
    expect((await verifyHead({ tree_size: 4, root: 'f'.repeat(64) })).ok).toBe(false);
  });

  it('bootstrap keyleri TOFU consistency başarısızsa kabul etmez', async () => {
    saveKtState({ tree_size: 1, root: '0'.repeat(64) });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/keys/log/head')) return new Response(JSON.stringify({ tree_size: 1, root: '1'.repeat(64) }), { status: 200 });
      return new Response('', { status: 404 });
    }));
    await expect(verifyBootstrapPublicKeys({ user: 'pub' })).resolves.toBe(false);
    vi.unstubAllGlobals();
  });

  it('bozuk checkpoint sessizce yok sayılamaz', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ tree_size: 2 }), { status: 200 })));
    await expect(fetchCheckpoint()).rejects.toThrow('malformed checkpoint');
    vi.unstubAllGlobals();
  });

  it('verifies cosign roundtrip and tampering', async () => {
    await sodiumReady;
    const pair = sodium.crypto_sign_keypair();
    const checkpoint: MerkleCheckpoint = { tree_size: 4, root: roots[4]!, timestamp: 1700000000000, server: 'https://example.test/keys/log/head', ci_signature: '' };
    checkpoint.ci_signature = b64(sodium.crypto_sign_detached(new TextEncoder().encode(canonicalCheckpoint(checkpoint)), pair.privateKey));
    expect(await verifyCheckpointSignature(checkpoint, b64(pair.publicKey))).toBe(true);
    expect(await verifyCheckpointSignature({ ...checkpoint, root: 'f'.repeat(64) }, b64(pair.publicKey))).toBe(false);
  });
});

describe('checkpoint zemini — günlük koşumlar arası sağlıklı büyüme', () => {
  it('checkpoint boyutundan ileri head + geçerli consistency kanıtı → ok (79→80 vakası)', async () => {
    await sodiumReady;
    clearKtState();
    const pair = sodium.crypto_sign_keypair();
    const signOk = async (cp: MerkleCheckpoint): Promise<boolean> => verifyCheckpointSignature(cp, b64(pair.publicKey));
    const cpBase: MerkleCheckpoint = { tree_size: 3, root: roots[3]!, timestamp: Date.now(), server: 'https://example.test/keys/log/head', ci_signature: '' };
    const cp = { ...cpBase, ci_signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(canonicalCheckpoint(cpBase)), pair.privateKey)) };
    // TOFU baseline (checkpoint'siz)
    expect((await verifyHead({ tree_size: 3, root: roots[3]! })).ok).toBe(true);
    // büyüme 3→5: consistency endpoint stub'ı GEÇERLİ kanıt döner
    const proof = [
      'cba8c596120bdb69debbd923d92cba948bde7c7d06a465a1bb7d98d3116038fa',
      'acaa04663a8547a2f70c60cc18f9378796b13c4f9a08f70d6adae662365b30c6',
      '28fb81e496897e0ce886f08602392e9239b65c659041e5202163e58ad898f444',
      '1da033bf8927ed69376d91533748494f7f5e88c20603dede2afc9bfd43d46f17',
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/keys/log/proof/consistency')) return new Response(JSON.stringify({ old_size: 3, new_size: 5, old_root: roots[3], new_root: await merkleRoot(leaves), proof }), { status: 200 });
      return new Response('', { status: 404 });
    }));
    const grown = { tree_size: 5, root: await merkleRoot(leaves) };
    expect((await verifyHead(grown, cp, signOk)).ok).toBe(true);
    // kök uyuşmayan büyüme → alarm KALIR
    expect((await verifyHead({ tree_size: 5, root: 'f'.repeat(64) }, cp, signOk)).ok).toBe(false);
    // GERİ SARMA (head checkpoint'in altında) → alarm
    expect((await verifyHead({ tree_size: 2, root: roots[2]! }, cp, signOk)).ok).toBe(false);
    // aynı boy + farklı kök → alarm
    expect((await verifyHead({ tree_size: 3, root: 'f'.repeat(64) }, cp, signOk)).ok).toBe(false);
    vi.unstubAllGlobals();
  });
});
