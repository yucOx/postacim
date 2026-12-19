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
