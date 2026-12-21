import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../state/settingsStore';
import { playSound, startRing, stopRing } from './sound';

const initial = useSettingsStore.getState();
afterEach(() => {
  stopRing();
  useSettingsStore.setState(initial);
  vi.unstubAllGlobals();
});

it('ships a short mono PCM cue with headroom for every switch', () => {
  const dir = new URL('../../public/sounds/', import.meta.url);
  const names = Object.keys(initial.soundKeys).map(key => key + '.wav');
  expect(readdirSync(dir).sort()).toEqual(names.sort());
  for (const name of names) {
    const wav = readFileSync(new URL(name, dir));
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(32000);
    const samples = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
    expect(samples.length).toBeLessThan(64000);
    const peak = samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    expect(peak).toBeGreaterThan(1500);
    expect(peak).toBeLessThan(8000);
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(0);
  }
});

it('previews respect zero volume, and muted notifications never open audio', () => {
  const audio = vi.fn();
  vi.stubGlobal('AudioContext', audio);
  initial.setSoundVolume(-5);
  playSound('friend', true);
  initial.setSoundVolume(101);
  expect(useSettingsStore.getState().soundVolume).toBe(100);
  useSettingsStore.setState({ soundOn: false });
  playSound('message');
  startRing();
  expect(audio).not.toHaveBeenCalled();
});
