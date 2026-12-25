import { describe, expect, it } from 'vitest';
import { createPqWindowGate, PQ_WINDOW_MESSAGES, PQ_WINDOW_MS, shouldRekeyWindow } from './pqWindowRekey';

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
});
