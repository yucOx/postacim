import { ParticipantEvent, type Participant } from 'livekit-client';
import type { Locale } from '../i18n/types';

export const callStatus = {
  tr: { excellent: 'Bağlantı çok iyi', good: 'Bağlantı iyi', poor: 'Bağlantı zayıf', lost: 'Bağlantı koptu', obs: 'OBS penceresini paylaş (sessiz)', invalid: 'Pencere doğrulanamadı. OBS projektör penceresini seç veya normal ekran paylaşımını kullan.' },
  en: { excellent: 'Excellent connection', good: 'Good connection', poor: 'Poor connection', lost: 'Connection lost', obs: 'Share OBS window without audio', invalid: 'Could not verify window. Choose the OBS projector window or use regular screen sharing.' },
  de: { excellent: 'Sehr gute Verbindung', good: 'Gute Verbindung', poor: 'Schwache Verbindung', lost: 'Verbindung verloren', obs: 'OBS-Fenster ohne Ton teilen', invalid: 'Fenster nicht erkannt. OBS-Projektorfenster wählen oder normale Bildschirmfreigabe verwenden.' },
  fr: { excellent: 'Excellente connexion', good: 'Bonne connexion', poor: 'Connexion faible', lost: 'Connexion perdue', obs: 'Partager la fenêtre OBS sans son', invalid: 'Fenêtre non reconnue. Choisissez le projecteur OBS ou utilisez le partage d’écran classique.' },
  es: { excellent: 'Conexión excelente', good: 'Buena conexión', poor: 'Conexión débil', lost: 'Conexión perdida', obs: 'Compartir ventana de OBS sin audio', invalid: 'No se pudo verificar la ventana. Selecciona el proyector de OBS o usa el uso compartido de pantalla normal.' },
} satisfies Record<Locale, Record<string, string>>;

export function watchConnection(participant: Participant, notify: () => void) {
  participant.on(ParticipantEvent.ConnectionQualityChanged, notify);
  return () => participant.off(ParticipantEvent.ConnectionQualityChanged, notify);
}
