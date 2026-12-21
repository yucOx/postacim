import { Track, type LocalParticipant } from 'livekit-client';

export function canShareWindow(participant: LocalParticipant) {
  const grant = participant.permissions;
  return !!grant?.canPublish && (!grant.canPublishSources.length ||
    grant.canPublishSources.includes(Track.sourceToProto(Track.Source.ScreenShare)));
}

// displaySurface is only a picker hint. Never send a monitor, tab, or
// unidentifiable capture when the caller asked to share a projector window.
export async function shareProjector(participant: LocalParticipant, current: () => boolean) {
  if (!current() || !canShareWindow(participant)) return 'cancelled';
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'window', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { max: 30 } },
    audio: false,
  });
  const [video] = stream.getVideoTracks();
  let active = false;
  try {
    if (!current() || !canShareWindow(participant) || !video || video.readyState === 'ended') return 'cancelled';
    if (video.getSettings().displaySurface !== 'window') return 'invalid';
    if (participant.getTrackPublication(Track.Source.ScreenShare)) return 'cancelled';
    video.contentHint = 'motion';
    await participant.publishTrack(video, {
      source: Track.Source.ScreenShare,
      videoCodec: 'vp9',
      screenShareEncoding: { maxBitrate: 2_500_000, maxFramerate: 30 },
    });
    if (!current() || video.readyState !== 'live') {
      video.stop();
      await participant.unpublishTrack(video, true);
      return 'cancelled';
    }
    active = true;
    return 'shared';
  } finally {
    for (const track of stream.getTracks()) {
      if (!active || track !== video) track.stop();
    }
  }
}
