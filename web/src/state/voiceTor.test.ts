import { describe, expect, it } from 'vitest';
import { shouldBlockVoiceForTor } from './voiceTor';

describe('Tor privacy voice kill switch', () => {
  it('blocks every voice/video join path when bootstrap enables tor_only', () => {
    expect(shouldBlockVoiceForTor(true)).toBe(true);
  });

  it('keeps normal deployments enabled', () => {
    expect(shouldBlockVoiceForTor(false)).toBe(false);
  });
});
