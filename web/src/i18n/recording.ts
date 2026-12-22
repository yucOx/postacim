import type { Locale } from './types';

const en = {
  title: 'Voice message', record: 'Record', stop: 'Stop', retry: 'Record again', use: 'Attach recording',
  error: 'Recording failed. Check microphone access and browser support.', gallery: 'GIFs, stickers and emoji',
  stats: 'Incoming media', loss: 'Packet loss', jitter: 'Peak jitter', tracks: 'Streams', rate: 'Receive rate',
};
export const recording: Record<Locale, typeof en> = {
  en,
  tr: { title: 'Sesli mesaj', record: 'Kaydet', stop: 'Durdur', retry: 'Yeniden kaydet', use: 'Kaydı ekle',
    error: 'Kayıt başlatılamadı. Mikrofon iznini ve tarayıcı desteğini kontrol et.', gallery: 'GIF, çıkartma ve emoji',
    stats: 'Gelen medya', loss: 'Paket kaybı', jitter: 'En yüksek jitter', tracks: 'Akış', rate: 'Alım hızı' },
  de: { title: 'Sprachnachricht', record: 'Aufnehmen', stop: 'Stoppen', retry: 'Neu aufnehmen', use: 'Aufnahme anhängen',
    error: 'Aufnahme fehlgeschlagen. Mikrofonzugriff und Browser prüfen.', gallery: 'GIFs, Sticker und Emoji',
    stats: 'Empfangene Medien', loss: 'Paketverlust', jitter: 'Max. Jitter', tracks: 'Streams', rate: 'Empfangsrate' },
  fr: { title: 'Message vocal', record: 'Enregistrer', stop: 'Arrêter', retry: 'Réenregistrer', use: 'Joindre',
    error: 'Échec de l’enregistrement. Vérifiez le micro et le navigateur.', gallery: 'GIF, autocollants et emoji',
    stats: 'Médias reçus', loss: 'Perte de paquets', jitter: 'Gigue maximale', tracks: 'Flux', rate: 'Débit reçu' },
  es: { title: 'Mensaje de voz', record: 'Grabar', stop: 'Detener', retry: 'Volver a grabar', use: 'Adjuntar grabación',
    error: 'Error al grabar. Comprueba el micrófono y el navegador.', gallery: 'GIF, stickers y emoji',
    stats: 'Medios recibidos', loss: 'Pérdida de paquetes', jitter: 'Fluctuación máxima', tracks: 'Flujos', rate: 'Recepción' },
};
