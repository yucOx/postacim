import { useEffect, useRef, useState } from 'react';
import { Camera, Mic, Square } from 'lucide-react';
import { useI18nStore } from '../i18n/store';
import type { Locale } from '../i18n/types';
import { useT } from '../i18n/I18nProvider';
import { useMediaStore } from '../state/mediaStore';

const labels = {
  tr: { cam: 'Kamerayı dene', mic: 'Mikrofonu dene', stop: 'Durdur', level: 'Mikrofon seviyesi', hint: 'Test yalnızca bu cihazda çalışır. Ses ve görüntü paylaşılmaz.', names: 'İzin iste ve cihaz adlarını göster', failed: 'Test başlatılamadı. İzinleri ve seçili cihazı kontrol et.' },
  en: { cam: 'Test camera', mic: 'Test microphone', stop: 'Stop', level: 'Microphone level', hint: 'Tests run on this device. Test audio and video are not shared.', names: 'Request access and show device names', failed: 'Could not start the test. Check permissions and the selected device.' },
  de: { cam: 'Kamera testen', mic: 'Mikrofon testen', stop: 'Stoppen', level: 'Mikrofonpegel', hint: 'Der Test läuft lokal. Testbild und Ton werden nicht übertragen.', names: 'Zugriff anfordern und Gerätenamen anzeigen', failed: 'Test fehlgeschlagen. Berechtigungen und Geräteauswahl prüfen.' },
  fr: { cam: 'Tester la caméra', mic: 'Tester le micro', stop: 'Arrêter', level: 'Niveau du micro', hint: 'Le test reste sur cet appareil. Le son et l’image du test ne sont pas partagés.', names: 'Demander l’accès et afficher les noms des appareils', failed: 'Échec du test. Vérifiez les autorisations et le périphérique choisi.' },
  es: { cam: 'Probar cámara', mic: 'Probar micrófono', stop: 'Detener', level: 'Nivel del micrófono', hint: 'La prueba es local. No se comparten el audio ni el vídeo de la prueba.', names: 'Solicitar acceso y mostrar los nombres de dispositivos', failed: 'Error al iniciar la prueba. Revisa los permisos y el dispositivo seleccionado.' },
} satisfies Record<Locale, Record<string, string>>;

type Kind = 'cam' | 'mic';

/** Preview streams are never published to LiveKit. A canceled permission
 *  prompt can resolve late, so each request owns its own disposal closure. */
export default function DevicePreview() {
  const copy = labels[useI18nStore((s) => s.locale)];
  const { t } = useT();
  const selected = useMediaStore((s) => s.selected);
  const loadDevices = useMediaStore((s) => s.loadDevices);
  const video = useRef<HTMLVideoElement>(null);
  const meter = useRef<HTMLMeterElement>(null);
  const stop = useRef<() => void>(() => {});
  const [active, setActive] = useState<Kind | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => () => stop.current(), []);

  const toggle = async (kind: Kind) => {
    stop.current();
    setFailed(false);
    if (kind === active) {
      setActive(null);
      setPending(false);
      return;
    }
    setActive(kind);
    setPending(true);
    let canceled = false;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    const dispose = () => {
      canceled = true;
      cancelAnimationFrame(frame);
      if (video.current) video.current.srcObject = null;
      if (meter.current) meter.current.value = 0;
      stream?.getTracks().forEach(track => track.stop());
      void context?.close().catch(() => {});
    };
    stop.current = dispose;
    const fail = () => {
      if (canceled) return;
      dispose();
      setFailed(true);
      setActive(null);
      setPending(false);
    };
    try {
      const deviceId = selected[kind];
      const input = deviceId ? { deviceId: { exact: deviceId } } : true;
      stream = await navigator.mediaDevices.getUserMedia(kind === 'cam' ? { video: input } : { audio: input });
      if (canceled) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      stream.getTracks().forEach(track => track.addEventListener('ended', fail, { once: true }));
      if (kind === 'cam') {
        const el = video.current!;
        el.srcObject = stream;
        await el.play();
      } else {
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        await context.resume();
        if (canceled) return;
        const samples = new Float32Array(analyser.fftSize);
        const update = () => {
          if (canceled || !meter.current) return;
          analyser.getFloatTimeDomainData(samples);
          let power = 0;
          for (const sample of samples) power += sample * sample;
          const rms = Math.sqrt(power / samples.length);
          meter.current.value = Math.max(0, 60 + 20 * Math.log10(rms));
          frame = requestAnimationFrame(update);
        };
        update();
      }
      if (!canceled) {
        setPending(false);
        void loadDevices();
      }
    } catch {
      fail();
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-night-600 bg-night-800 p-3">
      <p className="text-xs leading-relaxed text-paper-300">{copy.hint}</p>
      <video ref={video} hidden={active !== 'cam' || pending} muted playsInline aria-label={copy.cam}
        className="aspect-video w-full -scale-x-100 rounded-xl bg-night-950 object-contain" />
      <meter ref={meter} hidden={active !== 'mic' || pending} min={0} max={60} aria-label={copy.level} className="h-6 w-full" />
      <div className="grid grid-cols-2 gap-2">
        {(['cam', 'mic'] as const).map(kind => {
          const Icon = active === kind ? Square : kind === 'cam' ? Camera : Mic;
          return (
            <button type="button" key={kind} aria-pressed={active === kind} disabled={refreshing}
              className="btn-ghost min-h-11 px-2 text-xs aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300"
              onClick={() => void toggle(kind)}>
              <Icon size={15} className="shrink-0" />
              {active === kind ? copy.stop : copy[kind]}
            </button>
          );
        })}
      </div>
      {(pending || refreshing) && <p role="status" className="text-xs text-paper-300">{t('shell.loading')}</p>}
      {failed && <p role="alert" className="text-xs text-red-300">{copy.failed}</p>}
      {!active && (
        <button type="button" className="min-h-10 rounded-lg px-1 text-xs text-lamp-300 hover:bg-night-700"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            setFailed(false);
            try { await loadDevices(true); } finally { setRefreshing(false); }
          }}>
          {copy.names}
        </button>
      )}
    </div>
  );
}
