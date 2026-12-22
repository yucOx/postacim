import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Room } from 'livekit-client';
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
import { useVoiceStore } from './voiceStore';

const initial = useVoiceStore.getState();
afterEach(() => useVoiceStore.setState(initial));

describe('yayın profilleri', () => {
  it('kayıtlı tercih yokken yüksek kalite seçer', () => {
    expect(initial.quality).toBe('yuksek');
  });

  it('yüksek kamera 1080p30 ister', async () => {
    const setCameraEnabled = vi.fn();
    const room = { localParticipant: { setCameraEnabled, getTrackPublication: () => undefined } } as unknown as Room;
    useVoiceStore.setState({ room, backgroundBlur: false });
    await initial.toggleCam();
    expect(setCameraEnabled).toHaveBeenCalledWith(true,
      expect.objectContaining({ resolution: expect.objectContaining({ height: 1080, frameRate: 30 }) }),
      expect.objectContaining({ videoEncoding: expect.objectContaining({ maxFramerate: 30 }) }),
    );
  });

  it.each([
    ['hizli', 360, 30, 800_000],
    ['dengeli', 720, 30, 2_500_000],
    ['yuksek', 1080, 60, 6_000_000],
  ] as const)('%s hızlı paylaşımda yakalama ile kodlayıcı eşleşir', async (quality, height, fps, maxBitrate) => {
    const setScreenShareEnabled = vi.fn();
    const room = { localParticipant: { setScreenShareEnabled, getTrackPublication: () => undefined } } as unknown as Room;
    useVoiceStore.setState({ room, quality });
    await initial.toggleScreen();
    expect(setScreenShareEnabled).toHaveBeenCalledWith(true,
      expect.objectContaining({ resolution: expect.objectContaining({ height, frameRate: fps }), contentHint: 'motion' }),
      expect.objectContaining({ screenShareEncoding: { maxFramerate: fps, maxBitrate } }),
    );
  });

  it('elle seçilen 30 FPS, VP9 hareket ipucunu ezmez', async () => {
    const mediaStreamTrack = { contentHint: 'motion' };
    const setScreenShareEnabled = vi.fn();
    const room = { localParticipant: { setScreenShareEnabled, getTrackPublication: () => ({ track: { mediaStreamTrack } }) } } as unknown as Room;
    useVoiceStore.setState({ room });
    await initial.startScreen({ w: 1280, h: 720, fps: 30, audio: false, surface: 'window' });
    expect(mediaStreamTrack.contentHint).toBe('motion');
    expect(setScreenShareEnabled.mock.calls[0][2].screenShareEncoding.maxFramerate).toBe(30);
  });
});
