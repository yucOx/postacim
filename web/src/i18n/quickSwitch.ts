import type { Locale } from './types';

interface SwitchCopy {
  title: string;
  placeholder: string;
  empty: string;
  community: string;
  friend: string;
  open: string;
  move: string;
}

export const quickSwitchCopy: Record<Locale, SwitchCopy> = {
  tr: { title: 'Hızlı geçiş', placeholder: 'Arkadaş, topluluk veya kanal ara', empty: 'Eşleşme bulunamadı', community: 'Topluluk', friend: 'Arkadaş', open: 'Aç', move: 'Seç' },
  en: { title: 'Quick switcher', placeholder: 'Find friends, communities or channels', empty: 'No matches found', community: 'Community', friend: 'Friend', open: 'Open', move: 'Select' },
  de: { title: 'Schnellwechsel', placeholder: 'Freunde, Communitys oder Kanäle suchen', empty: 'Keine Treffer', community: 'Community', friend: 'Freund', open: 'Öffnen', move: 'Auswählen' },
  fr: { title: 'Accès rapide', placeholder: 'Chercher un ami, une communauté ou un salon', empty: 'Aucun résultat', community: 'Communauté', friend: 'Ami', open: 'Ouvrir', move: 'Choisir' },
  es: { title: 'Acceso rápido', placeholder: 'Buscar amigos, comunidades o canales', empty: 'Sin resultados', community: 'Comunidad', friend: 'Amigo', open: 'Abrir', move: 'Elegir' },
};
