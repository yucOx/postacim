import { useT } from '../i18n/I18nProvider';

/** Avatar köşesine binen aktiflik noktası — Discord yeşil noktası.
 *  Yalnız çevrimiçiyken çizilir; çevrimdışı görsel işaret satırın
 *  sönük metnidir (nokta yok — gürültü olmasın). */
export default function OnlineDot({ online }: { online: boolean }) {
  const { t } = useT();
  if (!online) return null;
  return (
    <span
      className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-night-900 bg-lamp-400"
      role="img"
      aria-label={t('presence.online')}
      title={t('presence.online')}
    />
  );
}
