import { createMirrorProcessor, MIRROR_NAME } from './mirror';
import { Track, createLocalVideoTrack, type LocalParticipant, type LocalVideoTrack, type VideoCaptureOptions, type TrackPublishOptions } from 'livekit-client';

export const blurLabels = {
  tr: ['Arka planı bulanıklaştır', 'Bu cihazda işlenir', 'Bulanıklaştırma uygulanamadı. Cihaz desteğini kontrol et.'],
  en: ['Blur background', 'Processed on this device', 'Could not apply background blur. Check device support.'],
  de: ['Hintergrund weichzeichnen', 'Lokale Verarbeitung', 'Weichzeichnen fehlgeschlagen. Prüfe die Geräteunterstützung.'],
  fr: ['Flouter l’arrière-plan', 'Traitement sur cet appareil', 'Flou indisponible. Vérifie la compatibilité de ton appareil.'],
  es: ['Desenfocar fondo', 'Procesado en este dispositivo', 'No se pudo desenfocar el fondo. Comprueba la compatibilidad.'],
};

export class BlurSetupError extends Error {}

async function createBlur() {
  const { BackgroundProcessor } = await import('@livekit/track-processors');
  const processor = BackgroundProcessor({
    mode: 'background-blur',
    blurRadius: 10,
    assetPaths: { tasksVisionFileSet: '/blur', modelAssetPath: '/blur/selfie_segmenter.tflite' },
  });
  // Default processor emits an unfiltered clone of the first frame while
  // warming up. Wait for the first segmented frame instead.
  processor.transformer.isFirstFrame = false;
  return processor;
}

export async function changeBlur(track: LocalVideoTrack, enabled: boolean) {
  if (!enabled) return track.stopProcessor();
  let processor;
  try {
    processor = await createBlur();
    await track.setProcessor(processor);
  } catch (error) {
    if (processor && track.getProcessor() !== processor) await processor.destroy().catch(() => {});
    throw new BlurSetupError('Failed to prepare background blur', { cause: error });
  }
}

// LiveKit supports one processor per track. Never replace active privacy
// blur with a remembered mirror setting unless blur was explicitly disabled.
export async function changeMirror(track: LocalVideoTrack, enabled: boolean) {
  if (!enabled) return track.stopProcessor();
  const processor = createMirrorProcessor();
  try {
    await track.setProcessor(processor);
  } catch (error) {
    if (track.getProcessor() !== processor) await processor.destroy();
    throw error;
  }
}

// A muted publication ignores new capture options on unmute. Remove it when
// the effect changed. Prepare new video before publishing to avoid a raw frame.
export async function enableCamera(
  participant: LocalParticipant, capture: VideoCaptureOptions | undefined, publish: TrackPublishOptions, blur: boolean, mirror = false,
) {
  const existing = participant.getTrackPublication(Track.Source.Camera)?.videoTrack;
  // LiveKit ignores new capture/publish options when unmuting an existing track.
  const height = existing?.constraints?.height;
  const previous = typeof height === 'number' ? height : height?.ideal ?? height?.exact;
  const requested = capture?.resolution?.height;
  const changed = requested !== undefined && previous !== undefined && previous !== requested;
  const processor = existing?.getProcessor();
  const effect = processor ? (processor.name === MIRROR_NAME ? 'mirror' : 'blur') : 'none';
  const requestedEffect = blur ? 'blur' : mirror ? 'mirror' : 'none';
  const reusable = existing && !changed && effect === requestedEffect;
  if (existing && !reusable) await participant.unpublishTrack(existing);
  if (requestedEffect === 'none' || reusable) {
    await participant.setCameraEnabled(true, capture, publish);
    return;
  }
  const track = await createLocalVideoTrack(capture);
  try {
    if (blur) await changeBlur(track, true);
    else await changeMirror(track, true);
    await participant.publishTrack(track, publish);
  } catch (error) {
    track.stop();
    throw error;
  }
}
