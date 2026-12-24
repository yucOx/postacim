import { Track, type TrackProcessor, type VideoProcessorOptions } from 'livekit-client';

export const MIRROR_NAME = 'postacim-mirror';
export const mirrorLabels = {
  tr: ['Kamerayı herkes için aynala', 'Aynalamak için arka plan bulanıklığını kapat'],
  en: ['Mirror camera for everyone', 'Turn off background blur to mirror your camera'],
  de: ['Kamera für alle spiegeln', 'Zum Spiegeln Hintergrundunschärfe ausschalten'],
  fr: ['Inverser la caméra pour tous', 'Désactivez le flou pour inverser la caméra'],
  es: ['Reflejar la cámara para todos', 'Desactiva el desenfoque para reflejar la cámara'],
};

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
    name: MIRROR_NAME,
    async init({ track }: VideoProcessorOptions) {
      video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = new MediaStream([track]);
      await video.play(); canvas = document.createElement('canvas');
      if (!canvas.getContext('2d')) throw new Error('Canvas unavailable');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      output = canvas.captureStream(30).getVideoTracks()[0];
      if (!output) throw new Error('No mirror output');
      draw();
    },
    async restart(opts) { await this.destroy(); await this.init(opts); },
    async destroy() { if (frame !== null) cancelAnimationFrame(frame); frame = null; video?.pause(); if (video) video.srcObject = null; video = null; canvas = null; output?.stop(); output = undefined; },
    get processedTrack() { return output; },
  };
}
