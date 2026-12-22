export const NOTE_LIMIT = 120;
export const BARS = 36;
export type VoiceNote = { seconds: number; bars: number[] };

export function waveform(samples: number[]): number[] {
  return Array.from({ length: BARS }, (_, i) => {
    const start = Math.floor(i * samples.length / BARS);
    const stop = Math.max(start + 1, Math.floor((i + 1) * samples.length / BARS));
    return Math.round(100 * Math.min(1, Math.max(0, ...samples.slice(start, stop))));
  });
}

export function validNote(value: unknown, mime: string): value is VoiceNote {
  const v = value as Partial<VoiceNote> | null;
  return /^audio\/(webm|ogg|mp4)(;|$)/i.test(mime) &&
    typeof v?.seconds === 'number' && Number.isInteger(v.seconds) && v.seconds > 0 && v.seconds <= NOTE_LIMIT &&
    Array.isArray(v.bars) && v.bars.length === BARS && v.bars.every(n => Number.isInteger(n) && n >= 0 && n <= 100);
}

export function noteTime(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
