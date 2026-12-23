import { Track, type TrackProcessor, type VideoProcessorOptions } from 'livekit-client';

export function createMirrorProcessor(): TrackProcessor<Track.Kind.Video, VideoProcessorOptions> {
  let video: HTMLVideoElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let frame: number | null = null;
  let output: MediaStreamTrack | undefined;
  const draw = (): void => {
    if (!video || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx && video.videoWidth && video.videoHeight) {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      }
      ctx.save(); ctx.scale(-1, 1); ctx.drawImage(video, -canvas.width, 0, canvas.width, canvas.height); ctx.restore();
    }
    frame = requestAnimationFrame(draw);
  };
  return {
    name: 'postacim-mirror',
    async init({ track }: VideoProcessorOptions) {
      video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = new MediaStream([track]);
      await video.play(); canvas = document.createElement('canvas');
      const stream = canvas.captureStream(30); output = stream.getVideoTracks()[0]; frame = requestAnimationFrame(draw);
    },
    async restart(opts) { await this.destroy(); await this.init(opts); },
    async destroy() { if (frame !== null) cancelAnimationFrame(frame); frame = null; video?.pause(); video = null; canvas = null; output?.stop(); output = undefined; },
    get processedTrack() { return output; },
  };
}
