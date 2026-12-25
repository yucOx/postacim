import { describe, expect, it } from 'vitest';
import { forceRekeyAllowed, resetForceRekeyLimits, FORCE_REKEY_MIN_INTERVAL_MS } from './pqWindowRekey';
import { createPqWindowGate, PQ_WINDOW_MESSAGES, PQ_WINDOW_MS, requestPqForceRekey, registerPqForceRekeyHandler, shouldRekeyWindow } from './pqWindowRekey';

describe('PQ window rekey policy', () => {
  it('fires at message threshold or time threshold', () => {
    expect(shouldRekeyWindow(1_000, PQ_WINDOW_MESSAGES - 1, 1_000 + PQ_WINDOW_MS)).toBe(true);
    expect(shouldRekeyWindow(1_000, PQ_WINDOW_MESSAGES, 1_000)).toBe(true);
    expect(shouldRekeyWindow(1_000, 1, 1_000 + PQ_WINDOW_MS - 1)).toBe(false);
  });

  it('rejects invalid and backwards window inputs', () => {
    expect(shouldRekeyWindow(2_000, 100, 1_999)).toBe(false);
    expect(shouldRekeyWindow(1_000, -1, 2_000)).toBe(false);
    expect(shouldRekeyWindow(Number.NaN, 100, 2_000)).toBe(false);
  });

  it('allows one in-flight trigger per channel', () => {
    const gate = createPqWindowGate();
    expect(gate.tryStart('ch')).toBe(true);
    expect(gate.tryStart('ch')).toBe(false);
    expect(gate.tryStart('other')).toBe(true);
    gate.finish('ch');
    expect(gate.tryStart('ch')).toBe(true);
  });

  it('routes a compromise signal to the force handler, rate-limited per channel', () => {
    const seen: string[] = [];
    resetForceRekeyLimits();
    registerPqForceRekeyHandler(({ channelId }) => { if (channelId) seen.push(channelId); });
    requestPqForceRekey({ channelId: 'ch' });
    requestPqForceRekey({ channelId: 'ch' }); // aynı pencerede ikinci sinyal düşer — spam önleme
    expect(seen).toEqual(['ch']);
  });
});

describe('force rekey rate limit', () => {
  it('caps forced rekeys per channel per window — hostile dh_update spam cannot amplify rekeys', () => {
    resetForceRekeyLimits();
    const t0 = 1_000_000;
    expect(forceRekeyAllowed('ch1', t0)).toBe(true);
    expect(forceRekeyAllowed('ch1', t0 + 1000)).toBe(false);
    expect(forceRekeyAllowed('ch2', t0 + 2000)).toBe(true);
    expect(forceRekeyAllowed('ch1', t0 + FORCE_REKEY_MIN_INTERVAL_MS - 1)).toBe(false);
    expect(forceRekeyAllowed('ch1', t0 + FORCE_REKEY_MIN_INTERVAL_MS)).toBe(true);
  });
});
