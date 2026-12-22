import { Blend, Check, LoaderCircle } from 'lucide-react';
import { useVoiceStore } from '../state/voiceStore';
import { useI18nStore } from '../i18n/store';
import { blurLabels } from '../lib/blur';

export default function BlurControl() {
  const enabled = useVoiceStore(s => s.backgroundBlur);
  const pending = useVoiceStore(s => s.cameraPending);
  const toggle = useVoiceStore(s => s.toggleBlur);
  const [label, hint] = blurLabels[useI18nStore(s => s.locale)];
  return (
    <button type="button" className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-night-700 aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300"
      aria-pressed={enabled} disabled={pending} aria-busy={pending} onClick={() => void toggle()}>
      <Blend size={17} className="shrink-0" />
      <span className="flex-1">{label}<small className="block text-xs text-paper-400">{hint}</small></span>
      {pending ? <LoaderCircle className="motion-safe:animate-spin" size={16} /> : enabled && <Check size={16} />}
    </button>
  );
}
