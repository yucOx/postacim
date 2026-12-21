import { useState } from 'react';
import { Settings, Video, Waves } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useI18nStore } from '../i18n/store';
import type { Locale } from '../i18n/types';
import Modal from './Modal';
import ThemePicker from './ThemePicker';

const release = '1.5.0';
const copy: Record<Locale, { title: string; theme: string; call: string; done: string }> = {
  tr: {
    title: 'Yenilikler', done: 'Anladım',
    theme: 'Okyanus artık varsayılan tema. Önceki seçimini koruduk. Buradan veya daha sonra ayarlardan değiştirebilirsin.',
    call: 'İki kişilik görüşmede büyütmek istediğin kişiye dokun. Küçük pencereye dokunarak yer değiştir, büyük görüntüye dokunarak eski düzene dön. Kamerada Doldur ve Tam ekran seçeneklerini de deneyebilirsin.',
  },
  en: {
    title: 'What’s new', done: 'Got it',
    theme: 'Ocean is the new default. We kept your saved preference. Switch themes here or later in Settings.',
    call: 'In a one-to-one call, tap a person to focus. Tap the small preview to swap or the large view to return to the grid. Try Fill or Full screen on a focused camera.',
  },
  de: {
    title: 'Neu in Postacım', done: 'Verstanden',
    theme: 'Ozean ist jetzt Standard. Deine gespeicherte Auswahl bleibt erhalten. Ändere das Design hier oder später in den Einstellungen.',
    call: 'Tippe im Zweiergespräch auf eine Person, um sie zu vergrößern. Die kleine Vorschau tauscht die Ansichten, das große Bild führt zurück zum Raster. Du kannst das Kamerabild auch vergrößern oder im Vollbild anzeigen.',
  },
  fr: {
    title: 'Nouveautés', done: 'Compris',
    theme: 'Océan est le nouveau thème par défaut. Ton choix précédent est conservé. Change de thème ici ou plus tard dans les paramètres.',
    call: 'En appel à deux, touche une personne pour l’agrandir. Touche la vignette pour inverser les vues ou la grande image pour revenir à la grille. Tu peux aussi remplir le cadre ou passer en plein écran.',
  },
  es: {
    title: 'Novedades', done: 'Entendido',
    theme: 'Océano es el nuevo tema predeterminado. Conservamos tu elección anterior. Cambia el tema aquí o más tarde en Ajustes.',
    call: 'En una llamada de dos, toca a una persona para ampliarla. Toca la miniatura para intercambiar las vistas o la imagen grande para volver a la cuadrícula. También puedes rellenar el marco o usar la pantalla completa.',
  },
};

export default function WhatsNew({ account, paused }: { account: string; paused: boolean }) {
  const { t } = useT();
  const labels = copy[useI18nStore(s => s.locale)];
  const key = 'pgv_whats_new_' + account;
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(key) === release; } catch { return false; }
  });
  if (closed || paused) return null;
  const dismiss = () => {
    setClosed(true);
    try { localStorage.setItem(key, release); } catch { /* Session only. */ }
  };
  return (
    <Modal title={labels.title + ' · v' + release} onClose={dismiss}>
      <div className="flex flex-col gap-4 text-sm leading-relaxed text-paper-200">
        <div className="flex items-start gap-3">
          <Waves aria-hidden className="mt-1 shrink-0 text-lamp-400" size={20} />
          <p>{labels.theme}</p>
        </div>
        <div>
          <ThemePicker />
          <p className="mt-2 flex items-center gap-2 text-xs text-paper-300">
            <Settings aria-hidden size={15} className="shrink-0" />
            <span>{[t('settings.title'), t('settings.tabs.account'), t('profile.theme')].join(' → ')}</span>
          </p>
        </div>
        <div className="flex items-start gap-3 border-t border-night-700 pt-4">
          <Video aria-hidden className="mt-1 shrink-0 text-lamp-400" size={20} />
          <p>{labels.call}</p>
        </div>
        <button type="button" className="btn-lamp min-h-11" onClick={dismiss}>{labels.done}</button>
      </div>
    </Modal>
  );
}
