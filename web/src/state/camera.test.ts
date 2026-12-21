import { describe, expect, it, vi, beforeEach } from 'vitest';
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
vi.mock('../lib/sound', () => ({ playSound: vi.fn(), startRing: vi.fn(), stopRing: vi.fn() }));
vi.mock('../components/Toast', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() }, ToastContainer: () => null }));
vi.mock('../lib/translate', () => ({ translate: (k: string) => k }));
import { Room } from 'livekit-client';
import { toast } from '../components/Toast';
import { useVoiceStore } from './voiceStore';

import { useMediaStore } from './mediaStore';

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

beforeEach(() => {
  err.mockClear();
  useVoiceStore.setState({ cameraBusy: false, cameraPending: false, camOn: false });
});

describe('toggleCam hata mesajı', () => {
  it('NotReadableError → kamera kurtarma seçenekleri', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(useVoiceStore.getState().cameraBusy).toBe(true);
    expect(useVoiceStore.getState().camOn).toBe(false);
  });

  it('TrackStartError → aynı mesaj (eski adı)', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('x'), { name: 'TrackStartError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(useVoiceStore.getState().cameraBusy).toBe(true);
  });

  it('diğer hatalar → genel mesaj', async () => {
    useVoiceStore.setState({ room: roomFailingWith(Object.assign(new Error('x'), { name: 'NotAllowedError' })), camOn: false });
    await useVoiceStore.getState().toggleCam();
    expect(err).toHaveBeenCalledWith('call.toggleFail');
    useVoiceStore.setState({ room: null });
  });
});

it('retries the same camera and ignores concurrent requests', async () => {
  const room = roomFailingWith({ name: 'NotReadableError' });
  const enable = vi.mocked(room.localParticipant.setCameraEnabled);
  useMediaStore.getState().select('videoinput', 'obs');
  useVoiceStore.setState({ room });
  const { toggleCam } = useVoiceStore.getState();
  await Promise.all([toggleCam(), toggleCam()]);
  expect(enable).toHaveBeenCalledTimes(1);
  expect(useVoiceStore.getState().cameraBusy).toBe(true);
  enable.mockResolvedValueOnce(undefined);
  await toggleCam();
  expect(enable).toHaveBeenLastCalledWith(true, expect.objectContaining({ deviceId: { exact: 'obs' } }), expect.anything());
  expect(useVoiceStore.getState()).toMatchObject({ cameraBusy: false, cameraPending: false, camOn: true });
});

it('does not save a rejected camera switch', async () => {
  const room = { switchActiveDevice: vi.fn().mockResolvedValue(false) } as unknown as Room;
  useVoiceStore.setState({ room });
  useMediaStore.getState().select('videoinput', 'first');
  await useVoiceStore.getState().switchDevice('videoinput', 'busy');
  expect(useMediaStore.getState().selected.cam).toBe('first');
});

it('keeps audio and listed cameras when permission probing fails', async () => {
  const list = vi.spyOn(Room, 'getLocalDevices').mockImplementation(async (kind, request) => {
    if (kind === 'videoinput' && request) throw new Error('device busy');
    return [{ deviceId: kind, label: kind }] as MediaDeviceInfo[];
  });
  try {
    await useMediaStore.getState().loadDevices(true);
    expect(list).toHaveBeenCalledWith('videoinput', true);
    expect(list).toHaveBeenCalledWith('videoinput', false);
    const { audioinput, videoinput } = useMediaStore.getState().devices;
    expect(audioinput[0].deviceId).toBe('audioinput');
    expect(videoinput[0].deviceId).toBe('videoinput');
  } finally {
    list.mockRestore();
  }
});

it('lists devices without prompting for permissions by default', async () => {
  const list = vi.spyOn(Room, 'getLocalDevices').mockResolvedValue([]);
  try {
    await useMediaStore.getState().loadDevices();
    expect(list).toHaveBeenCalledWith('audioinput', false);
    expect(list).toHaveBeenCalledWith('videoinput', false);
    expect(list.mock.calls.every(([, request]) => request === false)).toBe(true);
  } finally {
    list.mockRestore();
  }
});
