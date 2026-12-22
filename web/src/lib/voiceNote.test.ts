import { expect, it } from 'vitest';
import { noteTime, waveform } from './voiceNote';

it('maps short, silent and long recordings to 36 bounded peaks', () => {
  expect(waveform([])).toEqual(Array(36).fill(0));
  expect(waveform([0.3])).toEqual(Array(36).fill(30));
  const levels = Array(1200).fill(0);
  levels[1199] = 1.2;
  expect(waveform(levels).at(-1)).toBe(100);
  expect(noteTime(65)).toBe('1:05');
});
