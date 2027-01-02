import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from '../crypto/bytes';
import { generateSignIdentity } from '../crypto/identity';
import { sodiumReady } from '../crypto/sodium';
import { openGate, type GateInput } from './envelopeGate';
import { signWrappedKey } from './keyenvelopes';

await sodiumReady;
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
});
beforeEach(() => store.clear());

const ada = generateSignIdentity();
const ghost = generateSignIdentity();
const key1 = randomBytes(32);
const key2 = randomBytes(32);

/** server payload for `me`; signed when a signer is given */
const envelope = (version: number, key: Uint8Array, signer?: { id: string; sign: typeof ada }, extra: Partial<GateInput> = {}): GateInput => {
  const wrapped = `sealed-${version}`;
  const signed = signer ? signWrappedKey('ch', version, 'me', wrapped, signer.id, signer.sign.signPrivateKey) : null;
  return {
    channelId: 'ch',
    version,
    key,
    envelope: { wrapped_key: wrapped, signer_id: signed?.signer_id, signature: signed?.signature },
    memberIds: ['me', 'ada'],
    signerKeys: signer ? [signer.sign.signPublicKey] : null,
    ...extra,
  };
};
const byAda = { id: 'ada', sign: ada };
const byGhost = { id: 'ghost', sign: ghost };
/** what the device remembers after accepting `version`, then a page reload */
const reloadedAfter = (version: number, key: Uint8Array) => {
  const gate = openGate('me');
  gate.remember('ch', version, key);
  gate.rememberPeople(['me', 'ada']);
  gate.commit();
  return openGate('me');
};

describe('envelope gate', () => {
  it('accepts an unknown chat once, signed or from an old client', () => {
    expect(openGate('me').judge(envelope(1, key1)).ok).toBe(true);
    expect(openGate('me').judge(envelope(1, key1, byAda)).ok).toBe(true);
    // a signature that is present but wrong is never treated as "unsigned"
    expect(openGate('me').judge(envelope(1, key1, byAda, { signerKeys: [ghost.signPublicKey] }))).toEqual({ ok: false, reason: 'signature' });
    expect(openGate('me').judge(envelope(1, key1, byAda, { signerKeys: null }))).toEqual({ ok: false, reason: 'signature' });
  });

  it('after a reload a known chat only advances with a member signature', () => {
    const gate = reloadedAfter(1, key1);
    expect(gate.judge(envelope(2, key2))).toEqual({ ok: false, reason: 'unsigned' });
    // an empty member list must not relax the rule
    expect(gate.judge(envelope(2, key2, undefined, { memberIds: [] }))).toEqual({ ok: false, reason: 'unsigned' });
    expect(gate.judge(envelope(2, key2, byAda))).toEqual({ ok: true, advanced: true, unknownSigner: false });
    expect(gate.judge(envelope(2, key2, byGhost))).toEqual({ ok: false, reason: 'signature' });
    expect(gate.judge(envelope(2, key2, byGhost, { memberIds: ['me', 'ada', 'ghost'] }))).toEqual({ ok: true, advanced: true, unknownSigner: true });
  });

  it('keys held only in memory count as known too', () => {
    expect(openGate('me').judge(envelope(2, key2, undefined, { held: { 1: key1 } }))).toEqual({ ok: false, reason: 'unsigned' });
  });

  it('never swaps or rolls back a version, but the same key may be re-wrapped by anyone', () => {
    const gate = reloadedAfter(2, key2);
    expect(gate.judge(envelope(2, key2)).ok).toBe(true);
    expect(gate.judge(envelope(2, key1))).toEqual({ ok: false, reason: 'changed' });
    expect(gate.judge(envelope(2, key1, byAda))).toEqual({ ok: false, reason: 'changed' });
    expect(gate.judge(envelope(1, key1, byAda))).toEqual({ ok: false, reason: 'downgrade' });
  });

  it('old epochs stay readable after their signer left', () => {
    const gate = reloadedAfter(3, randomBytes(32));
    expect(gate.judge(envelope(1, key1, byGhost, { history: true })).ok).toBe(true);
    expect(gate.judge(envelope(1, key1, byAda, { history: true, signerKeys: [ghost.signPublicKey] }))).toEqual({ ok: false, reason: 'signature' });
  });

  it('a future version cannot sneak in through the history list', () => {
    const gate = reloadedAfter(1, key1);
    expect(gate.judge(envelope(7, key2, undefined, { history: true }))).toEqual({ ok: false, reason: 'unsigned' });
    expect(gate.judge(envelope(7, key2, byGhost, { history: true }))).toEqual({ ok: false, reason: 'signature' });
    expect(gate.latest('ch')).toBe(1);
    expect(gate.latest('ch', { 3: key2 })).toBe(3);
    expect(gate.latest('other')).toBeNull();
  });

  it('a member who signed and then left can still hand over the next version', () => {
    expect(reloadedAfter(1, key1).judge(envelope(2, key2, byAda, { memberIds: ['me'] })).ok).toBe(true);
  });

  it('in a DM only the two parties may sign', () => {
    const gate = reloadedAfter(1, key1);
    expect(gate.judge(envelope(2, key2, byAda, { memberIds: [], dmPeerId: 'ada' })).ok).toBe(true);
    expect(gate.judge(envelope(2, key2, byGhost, { memberIds: ['ghost'], dmPeerId: 'ada' }))).toEqual({ ok: false, reason: 'signature' });
  });

  it('keeps accounts apart and never stores the key itself', async () => {
    reloadedAfter(1, key1);
    expect(openGate('other').judge(envelope(1, key1)).ok).toBe(true);
    const { b64 } = await import('../crypto/bytes');
    expect([...store.values()].join()).not.toContain(b64(key1));
  });
});

it('rejects retired signing keys above the version ceiling even for pinned envelopes', async () => {
  const { installBoundaries } = await import('./rotation');
  const { b64 } = await import('../crypto/bytes');
  installBoundaries([{channel_id:'ch',user_id:'ada',sign_public_key:b64(ada.signPublicKey),max_version:1}]);
  try {
    const gate=openGate('me');
    expect(gate.judge(envelope(1,key1,byAda,{history:true})).ok).toBe(true);
    expect(gate.judge(envelope(2,key2,byAda)).ok).toBe(false);
    gate.remember('ch',2,key2);
    expect(gate.judge(envelope(2,key2,byAda)).ok).toBe(false);
    expect(gate.judge(envelope(2,key2,{id:'ada',sign:ghost})).ok).toBe(true);
  } finally { installBoundaries([]); }
});
