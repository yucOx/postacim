import { useState } from 'react';
import { Bird, Coffee, Compass, History, Laugh, Lightbulb, PartyPopper, PersonStanding, Star } from 'lucide-react';
import { EMOJI_CATEGORIES, pushRecent, recentEmojis } from '../lib/emoji';
import { useT } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/store';

// kategori sekme ikonları — metin yerine gezinme dili (lucide)
const TAB_ICONS: Record<string, typeof Laugh> = {
  smiles: Laugh,
  people: PersonStanding,
  nature: Bird,
  food: Coffee,
  activity: PartyPopper,
  travel: Compass,
  objects: Lightbulb,
  symbols: Star,
};

// sekme etiketleri — i18n anahtarları derleme zamanında denetlenir
const CAT_LABEL: Record<string, MessageKey> = {
  smiles: 'composer.emojiCats.smiles',
  people: 'composer.emojiCats.people',
  nature: 'composer.emojiCats.nature',
  food: 'composer.emojiCats.food',
  activity: 'composer.emojiCats.activity',
  travel: 'composer.emojiCats.travel',
  objects: 'composer.emojiCats.objects',
  symbols: 'composer.emojiCats.symbols',
};

/** Ortak emoji seçici paneli — hem mesaj yazma (Composer) hem tepki modu
 *  (HoverActions) aynı bileşeni kullanır. Seçim onPick'e gider; kapatma ve
 *  konumlandırma çağıranın işi (className ile mutlak konum verilir).
 *  Görsel dil DeviceMenu popover'ıyla aynı: night-950/95 plaka. */
export default function EmojiPicker({
  onPick,
  className = '',
}: {
  onPick: (emoji: string) => void;
  className?: string;
}): React.ReactNode {
  const { t } = useT();
  const [cat, setCat] = useState(EMOJI_CATEGORIES[0]!.id);
  const [recent, setRecent] = useState<string[]>(() => recentEmojis());
  const emojis = EMOJI_CATEGORIES.find((c) => c.id === cat)?.emojis ?? [];

  // seçim: son kullanılanlara yaz, sonra çağırana bırak (kapatma onun işi)
  const pick = (emoji: string): void => {
    pushRecent(emoji);
    setRecent(recentEmojis());
    onPick(emoji);
  };

  const cell = (emoji: string): React.ReactNode => (
    <button
      key={emoji}
      type="button"
      onClick={() => pick(emoji)}
      aria-label={emoji}
      className="min-h-8 rounded-lg p-0.5 text-lg leading-none transition-transform hover:scale-125 hover:bg-night-800"
    >
      {emoji}
    </button>
  );

  return (
    <div
      role="dialog"
      aria-label={t('composer.emojiTitle')}
      className={`flex max-h-[min(28rem,55dvh)] w-72 flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-xl border border-night-700 bg-night-950/95 p-2 shadow-lg ${className}`}
    >
      <span className="plate px-0.5 text-brass-400">{t('composer.emojiTitle')}</span>
      <div className="flex gap-0.5">
        {EMOJI_CATEGORIES.map((c) => {
          const Icon = TAB_ICONS[c.id]!;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setCat(c.id)}
              title={t(CAT_LABEL[c.id]!)}
              aria-label={t(CAT_LABEL[c.id]!)}
              aria-pressed={cat === c.id}
              className={`min-h-8 flex-1 rounded-lg p-1 transition-colors ${
                cat === c.id ? 'bg-night-800 text-lamp-400' : 'text-paper-500 hover:bg-night-800 hover:text-paper-100'
              }`}
            >
              <Icon size={13} className="mx-auto block" aria-hidden />
            </button>
          );
        })}
      </div>
      <div className="grid max-h-72 min-h-20 grid-cols-8 gap-0.5 overflow-y-auto py-0.5">{emojis.map(cell)}</div>
      {recent.length > 0 && (
        // son kullanılanlar — altta sabit bölüm, kaydırma alanının dışında
        <div className="border-t border-night-700/60 pt-1.5">
          <span className="flex items-center gap-1 px-0.5 pb-1 font-display text-[9px] font-semibold uppercase tracking-[0.18em] text-paper-500">
            <History size={10} aria-hidden />
            {t('composer.recent')}
          </span>
          <div className="flex flex-wrap gap-0.5">{recent.slice(0, 16).map(cell)}</div>
        </div>
      )}
    </div>
  );
}
