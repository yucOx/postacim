// Kamera açılamayınca doğru neden söylensin: Chromium'un "Could not start video
// source"u (NotReadableError) Linux'ta çoğunlukla "aygıt başka bir programda
// açık" demektir — v4l2loopback sanal kamerası aynı anda tek okuyucuya izin
// verir. Genel "cihaz bağlı mı, izin var mı?" mesaju yanıltıyordu.
import { describe, expect, it, vi, beforeEach } from 'vitest';
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
vi.mock('../lib/sound', () => ({ playSound: vi.fn(), startRing: vi.fn(), stopRing: vi.fn() }));
vi.mock('../components/Toast', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() }, ToastContainer: () => null }));
vi.mock('../lib/translate', () => ({ translate: (k: string) => k }));
import type { Room } from 'livekit-client';
import { toast } from '../components/Toast';
import { useVoiceStore } from './voiceStore';

const err = vi.mocked(toast.error);

const roomFailingWith = (error: unknown): Room =>
  ({
    localParticipant: {
      setCameraEnabled: vi.fn(async () => {
        throw error;
      }),
      getTrackPublication: () => null,
    },
    disconnect: vi.fn(),
  }) as unknown as Room;

beforeEach(() => err.mockClear());

describe('toggleCam hata mesajı', () => {
  it('NotReadableError → kamera başka programda açık', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(err).toHaveBeenCalledWith('call.camInUse');
    expect(useVoiceStore.getState().camOn).toBe(false);
  });

  it('TrackStartError → aynı mesaj (eski adı)', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('x'), { name: 'TrackStartError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(err).toHaveBeenCalledWith('call.camInUse');
  });

  it('diğer hatalar → genel mesaj', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('x'), { name: 'NotAllowedError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(err).toHaveBeenCalledWith('call.toggleFail');
    useVoiceStore.setState({ room: null });
  });
});
