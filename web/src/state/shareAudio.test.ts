// yayın sesi fallback'i — sistem sesi için yakalanacak girişin seçimi.
// Gerçek cihaz adları bir Linux makinesinden (Ubuntu 26.04, PipeWire 1.6,
// Chrome 156): Chromium "Monitor of …" girişlerini listelemez, sistem sesi
// yalnız masaüstü uygulamasının yüklediği sanal mikrofondan gelir.
import { describe, expect, it, vi } from 'vitest';
import type { Room } from 'livekit-client';
// node ortamında AudioWorkletNode yok — RNNoise modülünü sahtele
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
import { findSystemAudioInput, useVoiceStore } from './voiceStore';

const dev = (kind: MediaDeviceInfo['kind'], label: string) => ({ kind, label });
const BRIDGE_LABEL = 'System audio monitor (postacim)';

/** Chrome 156 / Linux: izin verilmiş gerçek liste — Monitor girişi yok */
const CHROME_LINUX = [
  dev('audioinput', 'Default'),
  dev('audioinput', 'Raptor Lake-P/U/H cAVS Digital Microphone'),
  dev('audioinput', 'onn 4K Webcam Analog Stereo'),
  dev('videoinput', 'onn 4K Webcam'),
  dev('audiooutput', 'soundcore Q21i NC'),
];

describe('findSystemAudioInput', () => {
  it('masaüstü uygulamasının sanal mikrofonunu Monitor girişinden önce seçer', () => {
    const bridge = dev('audioinput', BRIDGE_LABEL);
    const monitor = dev('audioinput', 'Monitor of soundcore Q21i NC');
    expect(findSystemAudioInput([...CHROME_LINUX, monitor, bridge])).toBe(bridge);
  });

  it('sanal mikrofon yoksa ilk Monitor girişini seçer (yerelleştirilmiş ad dahil)', () => {
    const hdmi = dev('audioinput', 'Monitor of Raptor Lake-P/U/H cAVS HDMI / DisplayPort 3 Output');
    const izleme = dev('audioinput', 'İzleme: soundcore Q21i NC');
    expect(findSystemAudioInput([...CHROME_LINUX, hdmi, izleme])).toBe(hdmi);
  });

  it('Linux Chrome listesinde (Monitor yok, uygulama yok) hiçbir şey seçmez', () => {
    expect(findSystemAudioInput(CHROME_LINUX)).toBeUndefined();
  });

  it('aynı adlı çıkış cihazını ve izinsiz boş etiketleri seçmez', () => {
    const list = [...CHROME_LINUX, dev('audiooutput', BRIDGE_LABEL), dev('audioinput', '')];
    expect(findSystemAudioInput(list)).toBeUndefined();
  });
});

// Linux yayın sesi fallback'i (masaüstü uygulamasının sanal mikrofonu / Monitor
// girişi): monitör kaynağı uygulamanın KENDİ çaldığı arama sesini de taşır —
// izleyici yayından kendi sesini geri duyuyordu. Çekimde yankı engelleme açık
// olmalı (tarayıcı yalnız kendi çaldığını çıkarır); gürültü engelleme ve
// otomatik kazanç yayın sesine dokunmasın diye kapalı kalmalı.
const sysAudio = vi.hoisted(() => {
  const getUserMedia = vi.fn();
  const publishTrack = vi.fn(async () => ({}));
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
    mediaDevices: {
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'default', label: 'Default' },
        { kind: 'audioinput', deviceId: 'pw-sys', label: 'System audio monitor (postacim)' },
      ],
      getUserMedia,
    },
  });
  return { getUserMedia, publishTrack };
});

describe('Linux yayın sesi çekimi (yankı engelleme)', () => {
  it('sanal mikrofondan çekerken echoCancellation açık, gürültü engelleme/otomatik kazanç kapalı', async () => {
    const micTrack = { stop: vi.fn() };
    sysAudio.getUserMedia.mockResolvedValue({ getAudioTracks: () => [micTrack] });
    useVoiceStore.setState({
      room: {
        on: vi.fn(),
        off: vi.fn(),
        localParticipant: {
          setScreenShareEnabled: vi.fn(async () => undefined), // Electron/Linux: ses track'i vermez
          publishTrack: sysAudio.publishTrack,
          getTrackPublication: () => undefined,
        },
      } as unknown as Room,
      error: null,
    });
    await useVoiceStore.getState().startScreen({ w: 1280, h: 720, fps: 30, audio: true, surface: 'monitor' });

    expect(sysAudio.getUserMedia).toHaveBeenCalledTimes(1);
    const constraints = sysAudio.getUserMedia.mock.calls[0]![0].audio as Record<string, unknown>;
    expect(constraints.deviceId).toEqual({ exact: 'pw-sys' });
    expect(constraints.echoCancellation).toBe(true);
    expect(constraints.noiseSuppression).toBe(false);
    expect(constraints.autoGainControl).toBe(false);
    expect(sysAudio.publishTrack).toHaveBeenCalledWith(
      micTrack,
      expect.objectContaining({ source: 'screen_share_audio' }),
    );
    expect(useVoiceStore.getState().error).toBeNull();
    useVoiceStore.setState({ room: null });
  });
});
