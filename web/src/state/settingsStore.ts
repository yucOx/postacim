// Client-side notification prefs — the server never learns them. Sound is on
// by default (it's local WebAudio); desktop notifications are opt-in because
// they need a browser permission.
import { create } from 'zustand';

const VOLUME_KEY = 'pgv_notification_volume';

function loadVolume(): number {
  try {
    const value = Number(localStorage.getItem(VOLUME_KEY) ?? 70);
    return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 70;
  } catch {
    return 70;
  }
}

const SOUND_KEY = 'pgv_sound';
const DESKTOP_KEY = 'pgv_desktop';
const MUTE_KEY = 'pgv_muted_coms';
const CONVERSATION_MUTE_KEY = 'pgv_muted_conversations';
const ASKED_KEY = 'pgv_desktop_asked';
const PTT_KEY = 'pgv_ptt';
const PTT_HOTKEY = 'pgv_ptt_key';

// Her olayın kendi sesi ve anahtarı. soundOn ana anahtar olur — kapalıysa
// hiçbiri çalmaz; açıkken soundKeys hangi kategorinin çalacağını belirler.
export type SoundKey =
  | 'message'
  | 'mention'
  | 'call'
  | 'invite'
  | 'friend'
  | 'join'
  | 'leave'
  | 'mute'
  | 'unmute'
  | 'streamOn'
  | 'streamOff'
  | 'stream'
  | 'streamEnd'
  | 'pttStart'
  | 'pttStop'
  | 'camOn'
  | 'camOff'
  | 'deafen'
  | 'undeafen';

const SOUND_KEYS: Record<SoundKey, string> = {
  message: 'pgv_snd_msg',
  mention: 'pgv_snd_mention',
  call: 'pgv_snd_call',
  invite: 'pgv_snd_invite',
  friend: 'pgv_snd_friend',
  join: 'pgv_snd_join',
  leave: 'pgv_snd_leave',
  mute: 'pgv_snd_mute',
  unmute: 'pgv_snd_unmute',
  streamOn: 'pgv_snd_streamon',
  streamOff: 'pgv_snd_streamoff',
  stream: 'pgv_snd_stream',
  streamEnd: 'pgv_snd_streamend',
  pttStart: 'pgv_snd_pttstart',
  pttStop: 'pgv_snd_pttstop',
  camOn: 'pgv_snd_camon',
  camOff: 'pgv_snd_camoff',
  deafen: 'pgv_snd_deafen',
  undeafen: 'pgv_snd_undeafen',
};

function loadBool(key: string, dflt: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? dflt : v === '1';
  } catch {
    return dflt;
  }
}
function loadMuted(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(MUTE_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
}

/** PTT tuşu tercihi — KeyboardEvent.code biçiminde (fiziksel tuş, klavye
 *  düzeninden bağımsız; Discord keycode alışkanlığı). Varsayılan Space. */
function loadPttKey(): string {
  try {
    return localStorage.getItem(PTT_HOTKEY) || 'Space';
  } catch {
    return 'Space';
  }
}

/** KeyboardEvent.code → okunur tuş etiketi ('KeyV' → 'V', 'Space' → 'Space') */
export function pttKeyLabel(code: string): string {
  return code.replace(/^(Key|Digit)/, '');
}

interface SettingsState {
  /** play a chime on incoming messages */
  soundOn: boolean;
  soundVolume: number;
  setSoundVolume: (volume: number) => void;
  /** per-event sound switches — only consulted when soundOn is on */
  soundKeys: Record<SoundKey, boolean>;
  toggleSoundKey: (k: SoundKey) => void;
  /** OS-level notifications (requires granted permission + a secure context) */
  desktopOn: boolean;
  /** per-community sound mute — the unread badges stay, only the sound stops */
  mutedCommunities: string[];
  mutedConversations: string[];
  /** the one-time startup prompt was shown (never nag again) */
  desktopAsked: boolean;
  /** push-to-talk modu — kalıcı tercih; canlı uygulanması voiceStore'da */
  pushToTalk: boolean;
  /** PTT tuşu (KeyboardEvent.code) — default 'Space' */
  pttKey: string;
  setPushToTalk: (v: boolean) => void;
  setPttKey: (code: string) => void;
  toggleSound: () => void;
  enableDesktop: () => void;
  disableDesktop: () => void;
  markDesktopAsked: () => void;
  toggleCommunityMute: (communityId: string) => void;
  toggleConversationMute: (conversationId: string) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  soundVolume: loadVolume(),
  setSoundVolume: (value) => {
    if (!Number.isFinite(value)) return;
    const soundVolume = Math.max(0, Math.min(100, Math.round(value)));
    try {
      localStorage.setItem(VOLUME_KEY, String(soundVolume));
    } catch {
      // Private browsing: retain the in-memory setting.
    }
    set({ soundVolume });
  },
  soundOn: loadBool(SOUND_KEY, true),
  soundKeys: {
    message: loadBool(SOUND_KEYS.message, true),
    mention: loadBool(SOUND_KEYS.mention, true),
    call: loadBool(SOUND_KEYS.call, true),
    invite: loadBool(SOUND_KEYS.invite, true),
    friend: loadBool(SOUND_KEYS.friend, true),
    join: loadBool(SOUND_KEYS.join, true),
    leave: loadBool(SOUND_KEYS.leave, true),
    mute: loadBool(SOUND_KEYS.mute, true),
    unmute: loadBool(SOUND_KEYS.unmute, true),
    streamOn: loadBool(SOUND_KEYS.streamOn, true),
    streamOff: loadBool(SOUND_KEYS.streamOff, true),
    stream: loadBool(SOUND_KEYS.stream, true),
    streamEnd: loadBool(SOUND_KEYS.streamEnd, true),
    pttStart: loadBool(SOUND_KEYS.pttStart, true),
    pttStop: loadBool(SOUND_KEYS.pttStop, true),
    camOn: loadBool(SOUND_KEYS.camOn, true),
    camOff: loadBool(SOUND_KEYS.camOff, true),
    deafen: loadBool(SOUND_KEYS.deafen, true),
    undeafen: loadBool(SOUND_KEYS.undeafen, true),
  },
  desktopOn: loadBool(DESKTOP_KEY, false),
  mutedCommunities: loadMuted(),
  mutedConversations: (() => { try { return JSON.parse(localStorage.getItem(CONVERSATION_MUTE_KEY) ?? '[]') as string[]; } catch { return []; } })(),
  desktopAsked: loadBool(ASKED_KEY, false),
  pushToTalk: loadBool(PTT_KEY, false),
  pttKey: loadPttKey(),

  setPushToTalk: (v) => {
    try {
      localStorage.setItem(PTT_KEY, v ? '1' : '0');
    } catch {
      // private mode — session-only
    }
    set({ pushToTalk: v });
  },

  setPttKey: (code) => {
    try {
      localStorage.setItem(PTT_HOTKEY, code);
    } catch {
      // private mode — session-only
    }
    set({ pttKey: code });
  },

  toggleSound: () => {
    const next = !get().soundOn;
    try {
      localStorage.setItem(SOUND_KEY, next ? '1' : '0');
    } catch {
      // private mode — session-only
    }
    set({ soundOn: next });
  },

  toggleSoundKey: (k) => {
    const next = { ...get().soundKeys, [k]: !get().soundKeys[k] };
    try {
      localStorage.setItem(SOUND_KEYS[k], next[k] ? '1' : '0');
    } catch {
      // private mode — session-only
    }
    set({ soundKeys: next });
  },

  enableDesktop: () => {
    try {
      localStorage.setItem(DESKTOP_KEY, '1');
    } catch {
      // ignore
    }
    set({ desktopOn: true });
  },

  disableDesktop: () => {
    try {
      localStorage.setItem(DESKTOP_KEY, '0');
    } catch {
      // ignore
    }
    set({ desktopOn: false });
  },

  markDesktopAsked: () => {
    try {
      localStorage.setItem(ASKED_KEY, '1');
    } catch {
      // ignore
    }
    set({ desktopAsked: true });
  },

  toggleCommunityMute: (communityId) => {
    const cur = get().mutedCommunities;
    const next = cur.includes(communityId)
      ? cur.filter((id) => id !== communityId)
      : [...cur, communityId];
    try {
      localStorage.setItem(MUTE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    set({ mutedCommunities: next });
  },
  toggleConversationMute: (conversationId) => {
    const cur = get().mutedConversations;
    const next = cur.includes(conversationId) ? cur.filter((id) => id !== conversationId) : [...cur, conversationId];
    try { localStorage.setItem(CONVERSATION_MUTE_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    set({ mutedConversations: next });
  },
}));
