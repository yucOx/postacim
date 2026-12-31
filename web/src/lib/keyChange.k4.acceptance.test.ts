import { beforeEach, describe, expect, it, vi } from 'vitest';
import { b64, randomBytes } from '../crypto/bytes';
import { observeVerifiedIdentityKeys, approveRecoveredSignKey, detectIdentityChanges, isApprovedRecoveredSignKey, recoverySignKeyAlarm } from './keyChange';
import { api } from '../api/client';
import { merkleRoot } from '../crypto/keyTransparency';
import { entryHash, GENESIS_HASH } from './keytransparency';
import { useSecurityStore } from '../state/securityStore';
import { runBootIdentityCheck } from '../state/authStore';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/keygossip', () => ({ publishKeylogHead: vi.fn() }));
vi.mock('../lib/pqWindowRekey', () => ({ requestPqForceRekey: vi.fn() }));

describe('K4 identity key change detection', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  });

  it('prior recovery approval is one-time and forged later key still alarms', () => {
    const account = 'recovered-account';
    const rotated = 'ledger-rotated-sign';
    expect(recoverySignKeyAlarm(account, [{ user_id: account, sign_public_key: rotated }], 'current-sign')).toMatchObject({ alarm: true, changedKey: rotated });
    approveRecoveredSignKey(account, rotated);
    expect(isApprovedRecoveredSignKey(account, rotated)).toBe(true);
    expect(recoverySignKeyAlarm(account, [{ user_id: account, sign_public_key: rotated }], 'current-sign')).toEqual({ alarm: false });
    expect(recoverySignKeyAlarm(account, [{ user_id: account, sign_public_key: 'forged-sign' }], 'current-sign')).toMatchObject({ alarm: true });
    vi.unstubAllGlobals();
  });
  it('boot path forwards live sign key into ledger check', async () => {
    const run = vi.fn(async () => {});
    const sign = randomBytes(32);
    await runBootIdentityCheck(run, { id: 'me' }, randomBytes(32), sign);
    expect(run).toHaveBeenCalledWith('me', expect.any(Uint8Array), sign);
  });
  it('pins first verified encryption key across snapshots until explicit reverification', () => {
    const observe = (key: string) => observeVerifiedIdentityKeys(
      [{ user_id: 'peer', public_key: key, sign_public_key: 'same' }], new Set(['peer']));
    expect(observe('first')).toEqual([]);
    const changes = observe('second');
    expect(changes).toMatchObject([{ userId: 'peer', old: 'first', new: 'second' }]);
    expect(observe('third')[0]?.old).toBe('first');
    useSecurityStore.getState().flagIdentityChange(changes[0]!);
    useSecurityStore.getState().reverifyIdentity('peer');
    expect(observe('second')).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('raises warning when only X25519 encryption key changes', () => {
    expect(detectIdentityChanges([
      { user_id: 'peer', public_key: 'encryption-new', sign_public_key: 'sign-same' } as never,
    ], {
      peer: { publicKey: 'encryption-old', signPublicKey: 'sign-same', verified: true } as never,
    })).toEqual([expect.objectContaining({ userId: 'peer' })]);
  });

  it('boot check detects ledger contradiction against live sign key', async () => {
    const publicKey = randomBytes(32);
    const ledgerSign = b64(randomBytes(32));
    const currentSign = randomBytes(32);
    const entry = { id: 1, user_id: 'me', public_key: b64(publicKey), sign_public_key: ledgerSign, prev_hash: GENESIS_HASH, entry_hash: '' , created_at: 0 };
    entry.entry_hash = await entryHash(entry.prev_hash, entry.user_id, entry.public_key, entry.sign_public_key);
    const root = await merkleRoot([entry.entry_hash]);
    vi.mocked(api).mockImplementation(async (url) => {
      if (url === '/keys/log/head') return { tree_size: 1, root };
      if (url === '/keys/log?after=0&limit=500') return { entries: [entry], head: { id: 1, entry_hash: entry.entry_hash } };
      throw new Error(`unexpected API route: ${url}`);
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await useSecurityStore.getState().runKeyLogCheck('me', publicKey, currentSign);
    expect(typeof useSecurityStore.getState().keylogWarning).toBe('string');
    expect(useSecurityStore.getState().keylogWarning).toMatch(/sign|identity|key|anahtar/i);
    vi.unstubAllGlobals();
  });
});
