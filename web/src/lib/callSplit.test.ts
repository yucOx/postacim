import { expect, test } from 'vitest';
import { callSplit } from './callSplit';

test('voice leaves more room for messages and sharing prefers the side', () => {
  expect(callSplit(980, 800, 'audio').clamp()).toBeGreaterThan(callSplit(980, 800, 'video').clamp());
  expect(callSplit(980, 800, 'video').clamp()).toBe(360);
  expect(callSplit(980, 800, 'screen').right).toBe(true);
  expect(callSplit(980, 800, 'screen', 'bottom').right).toBe(false);
  expect(callSplit(980, 800, 'audio', 'right').right).toBe(true);
});

test('small windows retain controls and a usable chat', () => {
  expect(callSplit(320, 600, 'screen', 'right').right).toBe(false);
  expect(callSplit(320, 360, 'audio').overlay).toBe(true);
  expect(callSplit(820, 360, 'audio').right).toBe(true);
  expect(callSplit(740, 460, 'screen').clamp(999)).toBe(328);
  expect(callSplit(320, 460, 'video').clamp(-100)).toBe(190);
});
