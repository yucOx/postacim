import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSessionSecurity, useSecurityStore } from './securityStore';
import { api } from '../api/client';
import { b64, randomBytes } from '../crypto/bytes';
import { merkleRoot } from '../crypto/keyTransparency';
import { entryHash, GENESIS_HASH, syncKeyLog, verifyAgainstCheckpoint, type KeyLogEntry } from '../lib/keytransparency';
import { requestPqForceRekey } from '../lib/pqWindowRekey';
import { publishKeylogHead } from '../lib/keygossip';
vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/pqWindowRekey', () => ({ requestPqForceRekey: vi.fn() }));
vi.mock('../lib/keygossip', () => ({ publishKeylogHead: vi.fn() }));
beforeEach(() => {
  resetSessionSecurity();
  vi.resetAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
  useSecurityStore.setState({ keylogHead: null, keylogStamp: null, keylogUnavailable: false, keylogWarning: null, keylogForkWarning: null });
});
afterEach(() => vi.unstubAllGlobals());

const publicKey = randomBytes(32);
async function ledger() {
  const entries: KeyLogEntry[] = [];
  let prev = GENESIS_HASH;
  for (const user of ['me', 'new-registration']) {
    const key = user === 'me' ? b64(publicKey) : b64(randomBytes(32));
    const hash = await entryHash(prev, user, key, null);
    entries.push({ id: entries.length + 1, user_id: user, public_key: key, sign_public_key: null, prev_hash: prev, entry_hash: hash, created_at: 0 });
    prev = hash;
  }
  return entries;
}

async function serve(entries: KeyLogEntry[], size = entries.length) {
  const root = await merkleRoot(entries.slice(0, size).map((entry) => entry.entry_hash));
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === '/keys/log/head') return { tree_size: size, root };
    if (url === '/keys/log?after=0&limit=500') return { entries, head: { id: entries.length, entry_hash: entries.at(-1)!.entry_hash } };
    throw new Error(`unexpected API route: ${url}`);
  });
}

function expectUnavailable() {
  expect(useSecurityStore.getState()).toMatchObject({ keylogUnavailable: true, keylogWarning: null });
  expect(requestPqForceRekey).not.toHaveBeenCalled();
}

describe('K16 actual ledger-to-store classification', () => {
  it('keeps the first contradiction through ten rapid head notifications and runs one trailing check', async () => {
    await serve(await ledger());
    const respond = vi.mocked(api).getMockImplementation()!;
    let heads = 0;
    vi.mocked(api).mockImplementation(async (url) => {
      if (url === '/keys/log/head') {
        if (++heads > 1) throw new TypeError('offline');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return respond(url);
    });
    const mine = randomBytes(32);
    vi.useFakeTimers();
    try {
      const checks = [];
      for (let i = 0; i < 10; i++) {
        checks.push(useSecurityStore.getState().runKeyLogCheck('me', mine));
        expect(heads).toBe(1);
        await vi.advanceTimersByTimeAsync(100);
      }
      await Promise.all(checks);
      expect(useSecurityStore.getState().keylogWarning).toBe('sunucu kimliğinizi başka bir anahtarla yayınlıyor');
      expect(heads).toBe(2);
      expect(useSecurityStore.getState().keylogUnavailable).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await serve(await ledger());
    await useSecurityStore.getState().runKeyLogCheck('me', publicKey);
    expect(useSecurityStore.getState().keylogWarning).toBeTruthy();
    resetSessionSecurity();
    expect(useSecurityStore.getState().keylogWarning).toBeNull();
  });

  it('discards outstanding checks and queued work when the account changes', async () => {
    await serve(await ledger());
    const respond = vi.mocked(api).getMockImplementation()!;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(api).mockImplementationOnce(async (url) => {
      await blocked;
      return respond(url);
    });
    const check = useSecurityStore.getState().runKeyLogCheck;
    const old = check('old', randomBytes(32));
    const queued = check('old', randomBytes(32));
    useSecurityStore.getState().flagKeylogWarning('old account warning');
    await check('me', publicKey);
    release();
    await Promise.all([old, queued]);
    expect(useSecurityStore.getState().keylogWarning).toBeNull();
    expect(vi.mocked(api).mock.calls.filter(([url]) => url === '/keys/log/head')).toHaveLength(2);
  });

  it.each(['/keys/log/head', '/keys/log?after=0&limit=500'])('network failure at %s is unavailable, never an alarm or rekey', async (failedRoute) => {
    const entries = await ledger();
    const root = await merkleRoot(entries.map((entry) => entry.entry_hash));
    vi.mocked(api).mockImplementation(async (url) => {
      if (url === failedRoute) throw new TypeError('network unavailable');
      if (url === '/keys/log/head') return { tree_size: entries.length, root };
      throw new Error(`unexpected API route: ${url}`);
    });
    await useSecurityStore.getState().runKeyLogCheck('me', publicKey);
    expect(api).toHaveBeenCalledWith(failedRoute);
    expectUnavailable();
    expect(publishKeylogHead).not.toHaveBeenCalled();
  });

  it.each(['non-200', 'unreachable'])('%s checkpoint passes through independent:false to unavailable state', async (mode) => {
    const entries = await ledger();
    await serve(entries);
    if (mode === 'unreachable') vi.mocked(fetch).mockRejectedValue(new TypeError('offline'));
    expect(await verifyAgainstCheckpoint(entries)).toEqual({ ok: true, independent: false });
    await useSecurityStore.getState().runKeyLogCheck('me', publicKey);
    expectUnavailable();
    expect(useSecurityStore.getState().keylogHead?.id).toBe(2);
    expect(useSecurityStore.getState().keylogStamp).toBeTruthy();
    expect(publishKeylogHead).toHaveBeenCalledOnce();
  });

  it('registration after head fetch is cut from verification and produces no warning', async () => {
    const entries = await ledger();
    await serve(entries, 1);
    expect(await syncKeyLog({ myUserId: 'me', myPublicKeyB64: b64(publicKey) })).toEqual({
      ok: true, independent: false, head: { id: 1, entry_hash: entries[0]!.entry_hash },
    });
    expect(vi.mocked(api).mock.calls.map(([url]) => url)).toEqual(['/keys/log/head', '/keys/log?after=0&limit=500']);
    await useSecurityStore.getState().runKeyLogCheck('me', publicKey);
    expect(useSecurityStore.getState()).toMatchObject({ keylogWarning: null, keylogHead: { id: 1 } });
    expect(requestPqForceRekey).not.toHaveBeenCalled();
  });

  it.each(['broken-chain', 'own-key-contradiction'])('%s sets red-warning state without forcing a rekey', async (kind) => {
    const entries = await ledger();
    if (kind === 'broken-chain') entries[1]!.prev_hash = GENESIS_HASH;
    await serve(entries);
    await useSecurityStore.getState().runKeyLogCheck('me', kind === 'own-key-contradiction' ? randomBytes(32) : publicKey);
    expect(useSecurityStore.getState().keylogWarning).toEqual(expect.any(String));
    expect(useSecurityStore.getState().keylogWarning?.length).toBeGreaterThan(0);
    expect(useSecurityStore.getState().keylogUnavailable).toBe(false);
    expect(requestPqForceRekey).not.toHaveBeenCalled();
    expect(publishKeylogHead).not.toHaveBeenCalled();
  });
});
describe('KT warning classification', () => {
  it('bootstrap inclusion failure is generic KT warning, not view-split fork', () => {
    useSecurityStore.getState().flagKeylogWarning('bootstrap inclusion failed');
    const state = useSecurityStore.getState();
    expect(state.keylogWarning).toBe('bootstrap inclusion failed');
    expect(state.keylogForkWarning).toBeNull();
  });
  it('same-range conflicting gossip remains fork warning', () => {
    useSecurityStore.getState().flagKeylogFork('id=183 hash=deadbeef');
    const state = useSecurityStore.getState();
    expect(state.keylogForkWarning).toContain('id=183');
    expect(state.keylogWarning).toBeNull();
  });
});

async function serveOwn(signs: Uint8Array[]) {
  const entries: KeyLogEntry[] = [];
  let prev = GENESIS_HASH;
  for (const sign of signs) {
    const hash = await entryHash(prev, 'me', b64(publicKey), b64(sign));
    entries.push({ id: entries.length + 1, user_id: 'me', public_key: b64(publicKey), sign_public_key: b64(sign),
      prev_hash: prev, entry_hash: hash, created_at: Date.UTC(2025, 0, entries.length + 1) });
    prev = hash;
  }
  await serve(entries);
  return entries;
}

it('queues each historical key once with first date and remembers each approval', async () => {
  const [first, second, live] = [randomBytes(32), randomBytes(32), randomBytes(32)] as const;
  const entries = await serveOwn([first, first, second, live]);
  const state = useSecurityStore.getState;
  const check = () => state().runKeyLogCheck('me', publicKey, live);
  await check();
  expect(state().keylogWarning).toBeNull();
  expect(state().pendingRecoveryApprovals).toEqual([0, 2].map((i) => ({
    accountId: 'me', key: entries[i]!.sign_public_key, changedAt: new Date(entries[i]!.created_at).toLocaleDateString(),
  })));
  state().approveRecoveryKey();
  expect(state().recoveryApproval?.key).toBe(b64(second));
  await check();
  expect(state().pendingRecoveryApprovals).toHaveLength(1);
  state().approveRecoveryKey();
  await check();
  expect(state()).toMatchObject({ keylogWarning: null, recoveryApproval: null, pendingRecoveryApprovals: [] });
});

it('rejecting historical key keeps alarm across checks', async () => {
  const live = randomBytes(32);
  await serveOwn([randomBytes(32), live]);
  const check = () => useSecurityStore.getState().runKeyLogCheck('me', publicKey, live);
  await check();
  useSecurityStore.getState().rejectRecoveryKey();
  await check();
  expect(useSecurityStore.getState()).toMatchObject({ recoveryApproval: null, keylogWarning: expect.any(String) });
});

it('foreign latest key blocks approval and suggests signing in again', async () => {
  const live = randomBytes(32);
  await serveOwn([live, randomBytes(32)]);
  await useSecurityStore.getState().runKeyLogCheck('me', publicKey, live);
  expect(useSecurityStore.getState()).toMatchObject({
    recoveryApproval: null, pendingRecoveryApprovals: [], keylogWarning: expect.stringMatching(/yeniden giriş/),
  });
});

it('successful ledger check preserves independent envelope warnings', async () => {
  await serve(await ledger());
  const state = useSecurityStore.getState;
  state().flagKeylogWarning('yeni imzalayan doğrulanamadı');
  state().flagKeylogWarning('güvenilmez sohbet anahtarı reddedildi');
  await state().runKeyLogCheck('me', publicKey);
  expect(state()).toMatchObject({ keylogWarning: null, unseenSignerWarning: 'yeni imzalayan doğrulanamadı',
    untrustedKeyWarning: 'güvenilmez sohbet anahtarı reddedildi' });
});

it('approves the dated first row once when the second row is current', async () => {
  const historical = randomBytes(32);
  const live = randomBytes(32);
  const entries = await serveOwn([historical, live]);
  const state = useSecurityStore.getState;
  await state().runKeyLogCheck('me', publicKey, live);
  expect(state()).toMatchObject({
    keylogWarning: null,
    pendingRecoveryApprovals: [{ accountId: 'me', key: b64(historical), changedAt: new Date(entries[0]!.created_at).toLocaleDateString() }],
  });
  state().approveRecoveryKey();
  expect(state()).toMatchObject({ recoveryApproval: null, pendingRecoveryApprovals: [], keylogWarning: null });
  await state().runKeyLogCheck('me', publicKey, live);
  expect(state()).toMatchObject({ recoveryApproval: null, pendingRecoveryApprovals: [], keylogWarning: null });
});

it('dismisses signer notices once per signer per session', () => {
  const state = useSecurityStore.getState;
  const notify = (id: string) => state().flagKeylogWarning('yeni imzalayan doğrulanamadı', id);
  notify('first');
  expect(state().unseenSignerWarning).toBeTruthy();
  state().dismissUnseenSigner();
  notify('first');
  expect(state().unseenSignerWarning).toBeNull();
  notify('second');
  expect(state().unseenSignerWarning).toBeTruthy();
  state().dismissUnseenSigner();
  notify('first');
  expect(state().unseenSignerWarning).toBeNull();
  resetSessionSecurity();
  notify('first');
  expect(state().unseenSignerWarning).toBeTruthy();
});

it('clears the untrusted key warning only after every rejected conversation accepts a key', () => {
  const state = useSecurityStore.getState;
  for (const id of ['channel', 'dm', 'channel']) {
    state().flagKeylogWarning('güvenilmez sohbet anahtarı reddedildi', id);
  }
  state().noteKeyAccepted('other');
  state().noteKeyAccepted('channel');
  state().noteKeyAccepted('channel');
  expect(state().untrustedKeyWarning).toBeTruthy();
  state().noteKeyAccepted('dm');
  expect(state().untrustedKeyWarning).toBeNull();
});

it('records the verified ledger head once every old key is approved, and only then', async () => {
  const [first, second, live] = [randomBytes(32), randomBytes(32), randomBytes(32)] as const;
  const entries = await serveOwn([first, second, live]);
  const state = useSecurityStore.getState;
  await state().runKeyLogCheck('me', publicKey, live);
  state().approveRecoveryKey();
  expect(state()).toMatchObject({ keylogHead: null, keylogStamp: null });
  expect(publishKeylogHead).not.toHaveBeenCalled();
  state().approveRecoveryKey();
  const recorded = { keylogHead: { id: 3, entry_hash: entries[2]!.entry_hash }, keylogStamp: expect.any(String), keylogWarning: null };
  expect(state()).toMatchObject(recorded);
  expect(publishKeylogHead).toHaveBeenCalledOnce();
  // sonraki açılış: soru yok, damga yine var
  resetSessionSecurity();
  await state().runKeyLogCheck('me', publicKey, live);
  expect(state()).toMatchObject({ ...recorded, recoveryApproval: null });
});

it('rejecting an old key never records the ledger head', async () => {
  const live = randomBytes(32);
  await serveOwn([randomBytes(32), live]);
  const state = useSecurityStore.getState;
  await state().runKeyLogCheck('me', publicKey, live);
  state().rejectRecoveryKey();
  await state().runKeyLogCheck('me', publicKey, live);
  expect(state()).toMatchObject({ keylogHead: null, keylogStamp: null });
});

it('a dropped connection on an account with an approved old key is not an identity alarm', async () => {
  const live = randomBytes(32);
  await serveOwn([randomBytes(32), live]);
  const state = useSecurityStore.getState;
  const check = () => state().runKeyLogCheck('me', publicKey, live);
  await check();
  state().approveRecoveryKey();
  const respond = vi.mocked(api).getMockImplementation()!;
  for (const failAt of [1, 2, 3]) {
    let calls = 0;
    vi.mocked(api).mockImplementation(async (url) => {
      if (++calls === failAt) throw new TypeError('offline');
      return respond(url);
    });
    await check();
    expect(state().keylogWarning).toBeNull();
  }
});
