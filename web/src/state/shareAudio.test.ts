// yayın sesi fallback'i — sistem sesi için yakalanacak girişin seçimi.
// Gerçek cihaz adları bir Linux makinesinden (Ubuntu 26.04, PipeWire 1.6,
// Chrome 156): Chromium "Monitor of …" girişlerini listelemez, sistem sesi
// yalnız masaüstü uygulamasının yüklediği sanal mikrofondan gelir.
import { describe, expect, it, vi } from 'vitest';
// node ortamında AudioWorkletNode yok — RNNoise modülünü sahtele
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
import { findSystemAudioInput } from './voiceStore';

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
