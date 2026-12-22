import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type LocalParticipant, type LocalVideoTrack, Track } from 'livekit-client';
import { BlurSetupError, changeBlur, enableCamera } from './blur';

const fake = vi.hoisted(() => ({
  camera: vi.fn(),
  processor: vi.fn(),
}));
vi.mock('livekit-client', async (original) => ({ ...await original<typeof import('livekit-client')>(), createLocalVideoTrack: fake.camera }));
vi.mock('@livekit/track-processors', () => ({ BackgroundProcessor: fake.processor }));

const camera = {
  setProcessor: vi.fn(), stopProcessor: vi.fn(), stop: vi.fn(), getProcessor: vi.fn(),
};
const participant = {
  getTrackPublication: vi.fn(), unpublishTrack: vi.fn(), publishTrack: vi.fn(), setCameraEnabled: vi.fn(),
};
const processor = { transformer: { isFirstFrame: true }, destroy: vi.fn(async () => {}) };
const capture = { deviceId: 'camera-1' };
const publish = { simulcast: false };
const enable = (blur: boolean) => enableCamera(participant as unknown as LocalParticipant, capture, publish, blur);

beforeEach(() => {
  vi.clearAllMocks();
  camera.getProcessor.mockReturnValue(undefined);
  participant.getTrackPublication.mockReturnValue(undefined);
  processor.transformer.isFirstFrame = true;
  fake.camera.mockResolvedValue(camera);
  fake.processor.mockReturnValue(processor);
});

describe('camera background blur', () => {
  it('uses the normal camera path without requesting the model by default', async () => {
    await enable(false);
    expect(participant.setCameraEnabled).toHaveBeenCalledWith(true, capture, publish);
    expect(fake.processor).not.toHaveBeenCalled();
  });

  it('attaches local segmentation before publication and suppresses raw first-frame output', async () => {
    await enable(true);
    expect(participant.getTrackPublication).toHaveBeenCalledWith(Track.Source.Camera);
    expect(fake.camera).toHaveBeenCalledWith(capture);
    expect(fake.processor).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'background-blur',
      assetPaths: { tasksVisionFileSet: '/blur', modelAssetPath: '/blur/selfie_segmenter.tflite' },
    }));
    expect(processor.transformer.isFirstFrame).toBe(false);
    expect(camera.setProcessor).toHaveBeenCalledBefore(participant.publishTrack);
    expect(participant.publishTrack).toHaveBeenCalledWith(camera, publish);
  });

  it('stops capture and never publishes unfiltered video if model setup fails', async () => {
    camera.setProcessor.mockRejectedValueOnce(new Error('WebGL unavailable'));
    await expect(enable(true)).rejects.toThrow(BlurSetupError);
    expect(participant.publishTrack).not.toHaveBeenCalled();
    expect(participant.setCameraEnabled).not.toHaveBeenCalled();
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(processor.destroy).toHaveBeenCalledOnce();
  });

  it('replaces an unprocessed muted track before re-enabling with blur', async () => {
    participant.getTrackPublication.mockReturnValue({ videoTrack: camera });
    await enable(true);
    expect(participant.unpublishTrack).toHaveBeenCalledBefore(fake.camera);
    expect(participant.setCameraEnabled).not.toHaveBeenCalled();
  });

  it('replaces a muted 720p track when switching to high', async () => {
    const old = { ...camera, constraints: { height: { ideal: 720 } } };
    participant.getTrackPublication.mockReturnValue({ videoTrack: old });
    await enableCamera(participant as unknown as LocalParticipant,
      { resolution: { width: 1920, height: 1080 } }, publish, false);
    expect(participant.unpublishTrack).toHaveBeenCalledWith(old);
    expect(participant.unpublishTrack).toHaveBeenCalledBefore(participant.setCameraEnabled);
  });

  it('reuses blurred camera after mute and detaches the processor on request', async () => {
    participant.getTrackPublication.mockReturnValue({ videoTrack: camera });
    camera.getProcessor.mockReturnValue(processor);
    await enable(true);
    expect(participant.setCameraEnabled).toHaveBeenCalledOnce();
    expect(fake.camera).not.toHaveBeenCalled();
    await changeBlur(camera as unknown as LocalVideoTrack, false);
    expect(camera.stopProcessor).toHaveBeenCalledOnce();
  });
});
