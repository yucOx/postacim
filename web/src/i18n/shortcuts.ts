import type { Locale } from './types';
import type { Shortcut } from '../lib/shortcuts';

type Labels = Record<Shortcut | 'title' | 'hint' | 'press' | 'invalid' | 'used' | 'off' | 'clear' | 'reset', string>;

export const shortcutCopy: Record<Locale, Labels> = {
  tr: {
    title: 'Kısayollar', quick: 'Hızlı geçiş', search: 'Sohbette ara', mic: 'Mikrofonu aç / kapat', deafen: 'Kulaklığı aç / kapat',
    hint: 'Bir kısayol seçip {key} ile bir harfe bas. Shift ekleyebilirsin. Yazarken ses kısayolları devre dışı. Bas-konuş tuşunu Ses ve Video bölümünden değiştir.',
    press: 'Tuşlara bas · Esc', invalid: 'Geçersiz veya ayrılmış tuş. Başka bir kombinasyon dene.',
    used: 'Bu kısayol kullanımda → ', off: 'Atanmamış', clear: 'Kaldır', reset: 'Varsayılanlara dön',
  },
  en: {
    title: 'Shortcuts', quick: 'Quick switch', search: 'Search conversation', mic: 'Toggle microphone', deafen: 'Toggle deafen',
    hint: 'Select a shortcut and press {key} with a letter. Shift is optional. Audio shortcuts pause in text fields. Change push-to-talk in media settings.',
    press: 'Press keys · Esc', invalid: 'Invalid or reserved shortcut. Try another combination.',
    used: 'Already assigned → ', off: 'Unassigned', clear: 'Clear', reset: 'Restore defaults',
  },
  de: {
    title: 'Tastenkürzel', quick: 'Schnellwechsel', search: 'Chat durchsuchen', mic: 'Mikrofon umschalten', deafen: 'Kopfhörer umschalten',
    hint: 'Kürzel auswählen und {key} mit einem Buchstaben drücken. Shift ist optional. In Textfeldern sind Audiokürzel deaktiviert. Push-to-Talk unter Medien ändern.',
    press: 'Tasten drücken · Esc', invalid: 'Ungültiges oder reserviertes Kürzel. Andere Kombination wählen.',
    used: 'Bereits belegt → ', off: 'Nicht belegt', clear: 'Entfernen', reset: 'Auf Standard zurücksetzen',
  },
  es: {
    title: 'Atajos', quick: 'Cambio rápido', search: 'Buscar en el chat', mic: 'Alternar micrófono', deafen: 'Alternar auriculares',
    hint: 'Elige un atajo y pulsa {key} con una letra. Puedes añadir Shift. Los atajos de audio se desactivan en campos de texto. Configura Pulsar para hablar en multimedia.',
    press: 'Pulsa teclas · Esc', invalid: 'Atajo no válido o reservado. Prueba otra combinación.',
    used: 'Ya asignado → ', off: 'Sin asignar', clear: 'Quitar', reset: 'Restaurar valores iniciales',
  },
  fr: {
    title: 'Raccourcis', quick: 'Accès rapide', search: 'Rechercher dans le chat', mic: 'Activer ou couper le micro', deafen: 'Activer ou couper le casque',
    hint: 'Choisis un raccourci et appuie sur {key} avec une lettre. Maj est facultative. Les raccourcis audio sont suspendus dans les champs de texte. Règle le mode Appuyer pour parler dans Médias.',
    press: 'Appuie sur les touches · Esc', invalid: 'Raccourci invalide ou réservé. Essaie une autre combinaison.',
    used: 'Déjà attribué → ', off: 'Non attribué', clear: 'Retirer', reset: 'Valeurs par défaut',
  },
};
