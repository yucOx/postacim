import { expect, it } from 'vitest';
import { rtcMetrics } from './rtcMetrics';

const base = { timestamp: 1000, packetsReceived: 10, packetsLost: 1, bytesReceived: 1000, jitter: 0.003 };
const next = { timestamp: 3000, packetsReceived: 108, packetsLost: 3, bytesReceived: 11000, jitter: 0.023 };
it('aggregates inbound bytes and lost packets over the interval, reports worst current jitter', () => {
  const before = new Map([['a', base], ['b', base]]);
  const after = new Map([['a', next], ['b', { ...next, jitter: .005, packetsReceived: 110, packetsLost: 1 }]]);
  expect(rtcMetrics(before, after)).toEqual({ streams: 2, loss: 1, jitter: 23, kbps: 80 });
});
it('does not present new tracks, repeated samples or counter resets as healthy traffic', () => {
  const before = new Map([['a', next]]);
  for (const sample of [new Map([['b', next]]), before, new Map([['a', { ...base, timestamp: 5000 }]])]) {
    expect(rtcMetrics(before, sample)).toMatchObject({ loss: null, kbps: null });
  }
});
it('handles late arrivals and empty reports', () => {
  expect(rtcMetrics(new Map(), new Map())).toEqual({ streams: 0, kbps: null, loss: null, jitter: null });
  expect(rtcMetrics(new Map([['a', base]]), new Map([['a', { ...next, packetsLost: -1 }]])).loss).toBe(0);
});
