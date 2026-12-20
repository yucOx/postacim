// stream ses anahtarı (biri yayın başlatınca) — varsayılan açık ve
// kapatılabilir. localStorage yok (node) → yükleyici varsayılana düşer.
import { describe, expect, it } from 'vitest';
import { useSettingsStore } from './settingsStore';

describe('stream ses anahtarı', () => {
  it('varsayılan olarak açık', () => {
    expect(useSettingsStore.getState().soundKeys.stream).toBe(true);
  });

  it('kapatılıp geri açılabilir', () => {
    useSettingsStore.getState().toggleSoundKey('stream');
    expect(useSettingsStore.getState().soundKeys.stream).toBe(false);
    useSettingsStore.getState().toggleSoundKey('stream');
    expect(useSettingsStore.getState().soundKeys.stream).toBe(true);
  });
});

// Discord envanterinden yeni sesler: yayın bitişi + PTT başlangıç/bitiş —
// varsayılan açık, her biri ayrı kapatılabilir (PTT her tuş basışında çalar)
describe('yeni ses anahtarları', () => {
  it.each(['streamEnd', 'pttStart', 'pttStop'] as const)('%s varsayılan açık ve kapatılabilir', (key) => {
    expect(useSettingsStore.getState().soundKeys[key]).toBe(true);
    useSettingsStore.getState().toggleSoundKey(key);
    expect(useSettingsStore.getState().soundKeys[key]).toBe(false);
    useSettingsStore.getState().toggleSoundKey(key);
    expect(useSettingsStore.getState().soundKeys[key]).toBe(true);
  });
});
