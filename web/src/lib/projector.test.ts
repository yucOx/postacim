import { afterEach, expect, it, vi } from 'vitest';
import { Track, type LocalParticipant } from 'livekit-client';
import { shareProjector } from './projector';

function setup(displaySurface?: string) {
  const video = { readyState: 'live', getSettings: () => ({ displaySurface }), stop: vi.fn() };
  const audio = { stop: vi.fn() };
  const capture = vi.fn(async () => ({ getVideoTracks: () => [video], getTracks: () => [video, audio] }));
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: capture } });
  const publishTrack = vi.fn(async () => {});
  const unpublishTrack = vi.fn();
  const permissions = { canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.ScreenShare)] };
  const participant = { permissions, getTrackPublication: () => undefined, publishTrack, unpublishTrack } as unknown as LocalParticipant;
  return { participant, permissions, video, audio, capture, publishTrack, unpublishTrack };
}
afterEach(() => vi.unstubAllGlobals());

it('shares only selected window video under screen-share permission', async () => {
  const m = setup('window');
  expect(await shareProjector(m.participant, () => true)).toBe('shared');
  expect(m.capture).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  expect(m.publishTrack).toHaveBeenCalledWith(m.video, expect.objectContaining({ source: Track.Source.ScreenShare }));
  expect(m.video.stop).not.toHaveBeenCalled();
  expect(m.audio.stop).toHaveBeenCalled();
});

it.each(['monitor', 'browser', undefined])('rejects %s source before publication', async (surface) => {
  const m = setup(surface);
  expect(await shareProjector(m.participant, () => true)).toBe('invalid');
  expect(m.publishTrack).not.toHaveBeenCalled();
  expect(m.video.stop).toHaveBeenCalled();
});

it('does not open a picker when screen sharing is disabled', async () => {
  const m = setup('window');
  m.permissions.canPublishSources = [Track.sourceToProto(Track.Source.Camera)];
  await shareProjector(m.participant, () => true);
  expect(m.capture).not.toHaveBeenCalled();
});

it('stops capture when publication fails', async () => {
  const m = setup('window');
  m.publishTrack.mockRejectedValueOnce(new Error('failed'));
  await expect(shareProjector(m.participant, () => true)).rejects.toThrow('failed');
  expect(m.video.stop).toHaveBeenCalled();
});

it('unpublishes when call ends during publication', async () => {
  const m = setup('window');
  let active = true;
  m.publishTrack.mockImplementation(async () => { active = false; });
  expect(await shareProjector(m.participant, () => active)).toBe('cancelled');
  expect(m.unpublishTrack).toHaveBeenCalledWith(m.video, true);
  expect(m.video.stop).toHaveBeenCalled();
});

it('stops late picker result if user dismissed the dialog', async () => {
  const m = setup('window');
  let active = true;
  const result = shareProjector(m.participant, () => active);
  active = false;
  expect(await result).toBe('cancelled');
  expect(m.video.stop).toHaveBeenCalled();
  expect(m.publishTrack).not.toHaveBeenCalled();
});
