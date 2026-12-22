import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Paperclip } from 'lucide-react';
import { useI18nStore } from '../i18n/store';
import { recording } from '../i18n/recording';
import { useMediaStore } from '../state/mediaStore';
import { NOTE_LIMIT, waveform, noteTime, type VoiceNote } from '../lib/voiceNote';
import { MAX_ATTACHMENT_BYTES } from '../lib/fileshare';

function Wave({ bars }: { bars: number[] }) {
  return <div aria-hidden className="flex h-9 items-center gap-0.5">
    {bars.map((n, i) => <i key={i} className="min-w-0 flex-1 rounded-full bg-lamp-400" style={{ height: Math.max(3, n / 3) }} />)}
  </div>;
}

export function VoicePlayer({ src, note, onError }: { src: string; note: VoiceNote; onError?: () => void }) {
  const copy = recording[useI18nStore(s => s.locale)];
  return <div className="w-72 max-w-full rounded-2xl border border-night-600 bg-night-900 p-3">
    <div className="flex items-center gap-2 text-xs text-paper-200">
      <Mic size={15}/>{copy.title}<span className="ml-auto font-mono">{noteTime(note.seconds)}</span>
    </div>
    <Wave bars={note.bars} />
    <audio controls preload="metadata" className="h-10 w-full" src={src} aria-label={copy.title} onError={onError} />
  </div>;
}

export default function Recorder({ onPick }: { onPick: (file: File, note: VoiceNote) => void }) {
  const copy = recording[useI18nStore(s => s.locale)];
  const [preview, setPreview] = useState<{ file: File; url: string; note: VoiceNote }>();
  const [phase, setPhase] = useState<'idle' | 'pending' | 'recording' | 'error'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [bars, setBars] = useState(() => waveform([]));
  const cancel = useRef<() => void>(() => {});
  const finish = useRef<() => void>(() => {});
  useEffect(() => {
    const onHide = () => {
      if (!document.hidden) return;
      if (phase === 'pending') {
        cancel.current();
        setPhase('idle');
      } else if (phase === 'recording') finish.current();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [phase]);
  useEffect(() => () => cancel.current(), []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function start() {
    cancel.current();
    setPreview(undefined);
    setPhase('pending');
    setElapsed(0);
    setBars(waveform([]));
    let cancelled = false;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let recorder: MediaRecorder | undefined;
    let tick: number | undefined;
    let timeout: number | undefined;
    function cleanup() {
      window.clearInterval(tick);
      window.clearTimeout(timeout);
      stream?.getTracks().forEach(track => track.stop());
      if (context && context.state !== 'closed') void context.close();
    }
    cancel.current = () => {
      cancelled = true;
      if (recorder?.state === 'recording') recorder.stop();
      cleanup();
    };
    function fail() {
      if (cancelled) return;
      cancel.current();
      setPhase('error');
    }
    try {
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m));
      if (!mimeType) return fail();
      const id = useMediaStore.getState().selected.mic;
      stream = await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true, video: false });
      if (cancelled) return cleanup();
      if (document.hidden) return fail();
      context = new AudioContext();
      const meter = context.createAnalyser();
      meter.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(meter);
      const data = new Float32Array(meter.fftSize);
      const levels: number[] = [];
      const chunks: Blob[] = [];
      let size = 0;
      const rec = recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
      const began = performance.now();
      rec.ondataavailable = e => {
        if (cancelled) return;
        size += e.data.size;
        if (size > MAX_ATTACHMENT_BYTES) return fail();
        chunks.push(e.data);
      };
      rec.onerror = fail;
      rec.onstop = () => {
        if (cancelled) return;
        cleanup();
        if (!size) return fail();
        const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'webm';
        const file = new File(chunks, 'postacim-voice-' + Date.now() + '.' + ext, { type: mimeType });
        const seconds = Math.min(NOTE_LIMIT, Math.max(1, Math.round((performance.now() - began) / 1000)));
        setPreview({ file, url: URL.createObjectURL(file), note: { seconds, bars: waveform(levels) } });
        setPhase('idle');
      };
      rec.start(500);
      setPhase('recording');
      finish.current = () => { if (rec.state === 'recording') rec.stop(); };
      timeout = window.setTimeout(finish.current, NOTE_LIMIT * 1000);
      tick = window.setInterval(() => {
        meter.getFloatTimeDomainData(data);
        let peak = 0;
        for (const n of data) peak = Math.max(peak, Math.abs(n));
        levels.push(Math.sqrt(peak));
        setBars(waveform(levels.slice(-36)));
        setElapsed(Math.floor((performance.now() - began) / 1000));
      }, 100);
    } catch { fail(); }
  }

  return <div className="flex flex-col gap-3">
    {preview ? <VoicePlayer src={preview.url} note={preview.note}/> : <>
      <Wave bars={bars}/>
      <div className="text-center font-mono text-sm">{noteTime(elapsed)} / {noteTime(NOTE_LIMIT)}</div>
    </>}
    {phase === 'error' && <p role="alert" className="text-sm text-stamp-400">{copy.error}</p>}
    {phase === 'recording'
      ? <button type="button" className="btn-lamp" onClick={() => finish.current()}><Square size={16}/>{copy.stop}</button>
      : <button type="button" className="btn-ghost" disabled={phase === 'pending'} onClick={() => void start()}>
        <Mic size={16}/>{preview ? copy.retry : copy.record}
      </button>}
    {preview && <button type="button" className="btn-lamp" onClick={() => onPick(preview.file, preview.note)}>
      <Paperclip size={16}/>{copy.use}
    </button>}
  </div>;
}
