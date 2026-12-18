// Bağımlılıksız emoji havuzu — tam seçici paneli (EmojiPicker) hem mesaj
// yazma hem tepki modunda aynı listeyi kullanır. 8 kategori + toplam ~600
// yaygın emoji; hepsi kaynakta doğrudan Unicode (kaçış yok), dosya UTF-8.
// Kategori id'leri i18n anahtarlarına denk gelir: composer.emojiCats.<id>.

export type EmojiCategoryId =
  | 'smiles'
  | 'people'
  | 'nature'
  | 'food'
  | 'activity'
  | 'travel'
  | 'objects'
  | 'symbols';

export interface EmojiCategory {
  id: EmojiCategoryId;
  emojis: string[];
}

// Not: cilt tonu varyantları ve ZWJ dizileri (aile/meslek) bilinçli olarak
// yok — havuz tekil ve öngörülebilir kalsın; hızlı tepki seti (QUICK_EMOJIS)
// reactions.ts'te ayrı durur.
export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    // gülüşler — yüz ifadeleri ve duygular
    id: 'smiles',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰',
      '😍', '🤩', '😘', '😚', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤔', '🤫',
      '🫡', '🤐', '🤨', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '😔', '🙁', '☹️', '😣',
      '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤬', '🤯', '😳',
      '🥵', '🥶', '😱', '😨', '😰', '😥', '😓', '😵', '😲', '🥱', '😴', '🤤', '😪', '😷',
      '🤒', '🤕', '🤢', '🤮', '🤧', '🥴', '😎', '🥸', '🤓', '🧐', '😈', '🤡', '👻', '💀',
    ],
  },
  {
    // insan/jestler — eller ve tekil kişiler
    id: 'people',
    emojis: [
      '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🫰', '🤟', '🤘', '🤙',
      '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '🫶',
      '👐', '🤲', '🤝', '🙏', '✍️', '💅', '🤳', '💪', '👀', '👅', '👄', '👶', '🧒', '👦',
      '👧', '🧑', '👨', '🧔', '👩', '🧓', '👴', '👵', '🙋', '🙇', '🤦', '🤷',
      '👮', '🥷', '👷', '🤴', '👸', '🧕', '🤵', '🤰', '💃', '🕺', '🧍', '🚶', '🏃', '👫',
    ],
  },
  {
    // hayvan-doğa — hayvanlar, bitkiler, gökyüzü
    id: 'nature',
    emojis: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸',
      '🐵', '🙈', '🙉', '🙊', '🐔', '🐧', '🐦', '🐤', '🦆', '🦅', '🦉', '🦇', '🐺', '🐗',
      '🐴', '🦄', '🐝', '🐛', '🦋', '🐌', '🐞', '🐜', '🕷️', '🦂', '🐢', '🐍', '🦎', '🐙',
      '🦑', '🦐', '🦀', '🐡', '🐠', '🐟', '🐬', '🐳', '🐋', '🦈', '🐊', '🐅', '🐆', '🐘',
      '🦏', '🐪', '🦒', '🦘', '🐄', '🐑', '🐐', '🦌', '🐕', '🐈', '🐓', '🦃', '🦚', '🦜',
      '🦢', '🕊️', '🦩', '🐇', '🦔', '🐉', '🌵', '🌲', '🌳', '🌴', '🌱', '🌿', '☘️', '🍀',
      '🍃', '🍂', '🍁', '🍄', '🌷', '🌹', '🌺', '🌸', '🌼', '🌻', '🌞', '🌙', '⭐', '🌈',
      '☀️', '⛅', '🌧️', '❄️', '⚡', '🔥', '🌊',
    ],
  },
  {
    // yiyecek — meyveden tatlıya, içecekten sofraya
    id: 'food',
    emojis: [
      '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍒', '🍑', '🥭', '🍍',
      '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️', '🌽', '🥕', '🧄', '🧅', '🥔',
      '🍠', '🥐', '🍞', '🥖', '🥨', '🥞', '🧀', '🍖', '🍗', '🥩', '🥓', '🍔',
      '🍟', '🍕', '🌭', '🥪', '🌮', '🌯', '🥙', '🥚', '🍳', '🥘', '🍲', '🥣', '🥗', '🍿',
      '🍱', '🍙', '🍚', '🍛', '🍜', '🍝', '🍣', '🍤', '🍡', '🥟', '🍦', '🍩', '🍪', '🎂',
      '🍰', '🧁', '🥧', '🍫', '🍬', '🍭', '🍯', '🍼', '🥛', '☕', '🍵', '🍺', '🍾', '🍷',
    ],
  },
  {
    // aktivite — spor, ödül, sahne ve oyun
    id: 'activity',
    emojis: [
      '⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏉', '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏏',
      '🥊', '🥋', '🎽', '🛹', '⛸️', '🎿', '⛷️', '🏂', '🪂', '🏋️', '🤸', '⛹️', '🏌️', '🏇',
      '🧘', '🏄', '🏊', '🚣', '🧗', '🚵', '🚴', '🏆', '🥇', '🥈', '🥉', '🏅', '🎖️', '🎫',
      '🎪', '🤹', '🎭', '🎨', '🎤', '🎧', '🎹', '🥁', '🎷', '🎺', '🎸', '🎻', '🎲', '♟️',
      '🎯', '🎮',
    ],
  },
  {
    // seyahat — taşıtlar, yerler ve yapılar
    id: 'travel',
    emojis: [
      '🚗', '🚕', '🚙', '🚌', '🏎️', '🚓', '🚑', '🚒', '🚐', '🚚', '🚜', '🛴', '🚲', '🛵',
      '🚨', '🚠', '🚃', '🚋', '🚞', '🚄', '🚅', '🚈', '🚂', '🚆', '🚇', '🚊',
      '✈️', '🛫', '🛬', '💺', '🛰️', '🚀', '🛸', '🚁', '🛶', '⛵', '🚤', '🛳️',
      '🚢', '⚓', '⛽', '🚧', '🚦', '🚥', '🗺️', '🗽', '🗼', '🏰', '🏯', '🎡', '🎢', '🎠',
      '⛲', '🏖️', '🏝️', '🌋', '⛰️', '🏔️', '🗻', '🏕️', '⛺', '🏠', '🏚️', '🏢', '🏥', '🏨',
      '🏪', '🌃',
    ],
  },
  {
    // nesneler — teknoloji, aletler, ev eşyası
    id: 'objects',
    emojis: [
      '⌚', '📱', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '🕹️', '📷', '📸', '📹', '🎥', '📞',
      '📺', '📻', '🎙️', '🧭', '⏱️', '⏰', '⏳', '📡', '🔋', '🔌', '💡', '🔦',
      '🕯️', '💸', '💵', '💰', '💳', '💎', '🔧', '🔨', '🛠️', '⛏️', '🔩', '⚙️', '🧲', '🔪',
      '🔮', '📿', '🧿', '🔭', '🔬', '💊', '💉', '🧬', '🧪', '🌡️',
      '🚽', '🚿', '🛁', '🧼', '🪥', '🧽', '🔑', '🗝️', '🚪', '🪑', '🛋️', '🛏️', '🧸', '🎁',
      '🎈', '🎀',
    ],
  },
  {
    // semboller — kalpler, işaretler, din/burç, müzik
    id: 'symbols',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓',
      '💗', '💖', '💘', '💝', '💟', '☮️', '✝️', '☪️', '☸️', '✡️', '🔯', '☯️',
      '❌', '⭕', '🛑', '⛔', '🚫', '💯', '💢', '🔞', '❗', '❓', '❔', '‼️', '⁉️', '⚠️',
      '♻️', '✅', '❎', '✳️', '❇️', '💠', '🌀', '💤', '♿', '🚹', '🚺', '🔄', '🔜', '🔝',
      '➕', '➖', '➗', '✖️', '♾️', '💲', '™️', '©️', '®️', '🔔', '🔕', '💬', '💭', '🎵',
      '🎶',
    ],
  },
];

// --- son kullanılanlar — yalnız bu cihaz, localStorage ---

const RECENT_KEY = 'pgv_recent_emojis';
const RECENT_LIMIT = 24;

/** son kullanılan emojiler (yeniden eskiye; en fazla 24) — özel modda boş döner */
export function recentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is string => typeof e === 'string').slice(0, RECENT_LIMIT);
  } catch {
    return []; // private mod / bozuk kayıt — sessizce boş
  }
}

/** emojiyi en başa al, tekilleştir, 24'te kes — kalıcı hata yutulur */
export function pushRecent(emoji: string): void {
  const next = [emoji, ...recentEmojis().filter((e) => e !== emoji)].slice(0, RECENT_LIMIT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // private mod — kayıt yok, akış bozulmaz
  }
}
