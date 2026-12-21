import { useSettingsStore, type SoundKey } from '../state/settingsStore';

// Each family owns one voice. Reversing a switch fades the previous cue.
const groups: Partial<Record<SoundKey, string>> = {
  message: 'inbox', mention: 'inbox', join: 'presence', leave: 'presence',
  mute: 'mic', unmute: 'mic', deafen: 'ears', undeafen: 'ears',
  pttStart: 'ptt', pttStop: 'ptt', camOn: 'camera', camOff: 'camera',
  streamOn: 'sharing', streamOff: 'sharing', stream: 'watch', streamEnd: 'watch',
};
const cooldown: Partial<Record<SoundKey, number>> = {
  message: 900, mention: 650, join: 300, leave: 300, friend: 500, invite: 500,
};
const last = new Map<SoundKey, number>();
const buffers = new Map<SoundKey, Promise<AudioBuffer>>();
let context: AudioContext | undefined;
type Voice = { key: SoundKey; gain?: AudioParam; stop?: () => void };
const playing = new Map<string, Voice>();

function load(ctx: AudioContext, key: SoundKey): Promise<AudioBuffer> {
  const cached = buffers.get(key);
  if (cached) return cached;
  const buffer = fetch(`/sounds/${key}.wav`).then(async response => {
    if (!response.ok) throw new Error('Missing sound');
    return ctx.decodeAudioData(await response.arrayBuffer());
  }).catch(error => {
    buffers.delete(key);
    throw error;
  });
  buffers.set(key, buffer);
  return buffer;
}

function silence(group: string): void {
  playing.get(group)?.stop?.();
  playing.delete(group);
}

async function play(key: SoundKey, group: string): Promise<void> {
  silence(group);
  const voice: Voice = { key };
  playing.set(group, voice);
  try {
    const ctx = context ??= new AudioContext();
    if (ctx.state === 'suspended') {
      // A blocked resume can stay pending until a later gesture. Never replay
      // notifications that arrived while the browser disallowed playback.
      void ctx.resume().catch(() => {});
    }
    const buffer = await load(ctx, key);
    // A call can be answered or a newer preview selected during decoding.
    if (playing.get(group) !== voice) return;
    if (ctx.state !== 'running') {
      playing.delete(group);
      return;
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    voice.gain = gain.gain;
    gain.gain.value = useSettingsStore.getState().soundVolume / 100;
    source.connect(gain).connect(ctx.destination);
    voice.stop = () => {
      gain.gain.setTargetAtTime(0, ctx.currentTime, .004);
      source.stop(ctx.currentTime + .025);
    };
    source.onended = () => {
      if (playing.get(group) === voice) playing.delete(group);
      source.disconnect();
      gain.disconnect();
    };
    source.start();
    if (key === 'join') {
      for (const cue of ['pttStart', 'pttStop'] as const) void load(ctx, cue).catch(() => {});
    }
  } catch {
    // Autoplay restrictions and unavailable audio devices must not block alerts.
    if (playing.get(group) === voice) playing.delete(group);
  }
}

export function playSound(key: SoundKey, force = false): void {
  const s = useSettingsStore.getState();
  if (!s.soundVolume || (!force && (!s.soundOn || !s.soundKeys[key]))) return;
  if (!force) {
    const now = performance.now();
    if (now - (last.get(key) ?? -Infinity) < (cooldown[key] ?? 0)) return;
    if (key === 'message' && playing.get('inbox')?.key === 'mention') return;
    last.set(key, now);
  }
  void play(key, force ? 'preview' : groups[key] ?? key);
}

let ringTimer: ReturnType<typeof setInterval> | undefined;
export function startRing(): void {
  stopRing();
  const s = useSettingsStore.getState();
  if (!s.soundOn || !s.soundKeys.call) return;
  playSound('call');
  ringTimer = setInterval(() => playSound('call'), 3000);
}

export function stopRing(): void {
  clearInterval(ringTimer);
  ringTimer = undefined;
  silence('call');
}

useSettingsStore.subscribe((s, prev) => {
  if (s.soundOn === prev.soundOn && s.soundKeys === prev.soundKeys && s.soundVolume === prev.soundVolume) return;
  for (const [group, voice] of playing) {
    if (!s.soundOn || !s.soundVolume || (!s.soundKeys[voice.key] && group !== 'preview')) silence(group);
    else if (context && voice.gain) voice.gain.setTargetAtTime(s.soundVolume / 100, context.currentTime, .015);
  }
});
