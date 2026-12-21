import { expect, it } from 'vitest';
import { ParticipantEvent, type Participant } from 'livekit-client';
import { watchConnection } from './callStatus';
import { GRID_GAP, tileGrid } from './tileGrid';

it.each([3, 6, 12, 24])('%i participants: quality updates stay local through 100 layout changes', (count) => {
  const listeners = Array.from({ length: count }, () => new EventTarget());
  const updates = Array<number>(count).fill(0);
  const event = new Event(ParticipantEvent.ConnectionQualityChanged);
  for (let frame = 0; frame < 100; frame++) {
    const off = listeners.map((target, i) => watchConnection({
      on: target.addEventListener.bind(target), off: target.removeEventListener.bind(target),
    } as unknown as Participant, () => { updates[i]++; }));
    const width = frame % 2 ? 375 : 1440;
    const grid = tileGrid(count, 16 / 9, width, 640);
    expect(grid.tileW * grid.cols + GRID_GAP * (grid.cols - 1)).toBeLessThanOrEqual(width);
    for (let i = 0; i < 10; i++) listeners[frame % count]!.dispatchEvent(event);
    off.forEach((unsubscribe) => unsubscribe());
    for (const target of listeners) target.dispatchEvent(event);
  }
  expect(updates).toEqual(updates.map((_, i) => Math.ceil((100 - i) / count) * 10));
});
