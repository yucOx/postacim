import type { Locale } from './types';

const en = {
  sticker: 'Stickers', emoji: 'Emoji', search: 'Search', add: 'Import', remove: 'Remove', undo: 'Undo',
  local: 'Imports stay on this device for your account. Choose an image to attach it.',
  invalid: 'Choose a valid image', storage: 'Device storage unavailable.',
  joy: 'Joy', love: 'Love', star: 'Star', angry: 'Angry', sad: 'Sad', wow: 'Wow',
};
export const mediaCopy: Record<Locale, typeof en> = {
  en,
  tr: {
    sticker: 'Çıkartma', emoji: 'Emoji', search: 'Ara', add: 'İçe aktar', remove: 'Kaldır', undo: 'Geri al',
    local: 'Eklediklerin bu cihazda hesabına kaydedilir. Mesaja eklemek için görsel seç.',
    invalid: 'Geçerli bir görsel seç', storage: 'Cihaz depolamasına erişilemiyor.',
    joy: 'Neşe', love: 'Sevgi', star: 'Yıldız', angry: 'Kızgın', sad: 'Üzgün', wow: 'Şaşkın',
  },
  de: {
    sticker: 'Sticker', emoji: 'Emoji', search: 'Suchen', add: 'Importieren', remove: 'Entfernen', undo: 'Rückgängig',
    local: 'Importe bleiben für dein Konto auf diesem Gerät. Wähle ein Bild als Anhang.',
    invalid: 'Wähle ein gültiges Bild', storage: 'Gerätespeicher nicht verfügbar.',
    joy: 'Freude', love: 'Liebe', star: 'Stern', angry: 'Wütend', sad: 'Traurig', wow: 'Erstaunt',
  },
  fr: {
    sticker: 'Stickers', emoji: 'Emoji', search: 'Rechercher', add: 'Importer', remove: 'Retirer', undo: 'Annuler',
    local: 'Les imports restent sur cet appareil pour ton compte. Sélectionne une image à joindre.',
    invalid: 'Choisis une image valide', storage: 'Stockage indisponible.',
    joy: 'Joie', love: 'Amour', star: 'Étoile', angry: 'Colère', sad: 'Triste', wow: 'Surprise',
  },
  es: {
    sticker: 'Stickers', emoji: 'Emoji', search: 'Buscar', add: 'Importar', remove: 'Quitar', undo: 'Deshacer',
    local: 'Los archivos importados se guardan en este dispositivo para tu cuenta. Elige una imagen para adjuntarla.',
    invalid: 'Elige una imagen válida', storage: 'Almacenamiento no disponible.',
    joy: 'Alegría', love: 'Amor', star: 'Estrella', angry: 'Enfado', sad: 'Triste', wow: 'Sorpresa',
  },
};
