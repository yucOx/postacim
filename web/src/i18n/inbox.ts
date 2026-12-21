import type { Locale } from './types';

const en = {
  title: 'Notifications', message: 'New message', empty: 'New messages and mentions will appear here during this session.',
  read: 'Mark all as read', clear: 'Clear all', unavailable: 'Conversation unavailable',
  alias: 'Private nickname', hint: 'Saved only on this device for your account.', remove: 'Remove',
  save: 'Save', failed: 'Could not save on this device.',
};

export const inboxCopy: Record<Locale, typeof en> = {
  en,
  tr: {
    title: 'Bildirimler', message: 'Yeni mesaj', empty: 'Bu oturumda gelen yeni mesajlar ve bahsetmeler burada görünecek.',
    read: 'Tümünü okundu say', clear: 'Tümünü temizle', unavailable: 'Sohbete erişilemiyor',
    alias: 'Özel takma ad', hint: 'Yalnızca bu cihazda, hesabın için kaydedilir.', remove: 'Kaldır',
    save: 'Kaydet', failed: 'Bu cihaza kaydedilemedi.',
  },
  de: {
    title: 'Benachrichtigungen', message: 'Neue Nachricht', empty: 'Neue Nachrichten und Erwähnungen dieser Sitzung erscheinen hier.',
    read: 'Alle als gelesen markieren', clear: 'Alle löschen', unavailable: 'Chat nicht verfügbar',
    alias: 'Privater Spitzname', hint: 'Nur auf diesem Gerät für dein Konto gespeichert.', remove: 'Entfernen',
    save: 'Speichern', failed: 'Speichern auf diesem Gerät fehlgeschlagen.',
  },
  es: {
    title: 'Notificaciones', message: 'Mensaje nuevo', empty: 'Aquí aparecerán los mensajes y menciones nuevos de esta sesión.',
    read: 'Marcar todo como leído', clear: 'Borrar todo', unavailable: 'Conversación no disponible',
    alias: 'Apodo privado', hint: 'Se guarda solo en este dispositivo para tu cuenta.', remove: 'Quitar',
    save: 'Guardar', failed: 'No se pudo guardar en este dispositivo.',
  },
  fr: {
    title: 'Notifications', message: 'Nouveau message', empty: 'Les nouveaux messages et mentions de cette session apparaîtront ici.',
    read: 'Tout marquer comme lu', clear: 'Tout effacer', unavailable: 'Conversation indisponible',
    alias: 'Surnom privé', hint: 'Enregistré uniquement sur cet appareil pour ton compte.', remove: 'Retirer',
    save: 'Enregistrer', failed: 'Enregistrement impossible sur cet appareil.',
  },
};
