// Central incoming-message notifier: sweet chime (unless muted) + optional OS
// notification while the tab is hidden. The message body never leaves the app
// — the OS toast only names the sender and the room (E2EE privacy: plaintext
// in a system-level notification tray is a different threat surface).
import { inboxCopy } from '../i18n/inbox';
import { useI18nStore } from '../i18n/store';
import { useAuthStore } from '../state/authStore';
import { useNotificationCenter } from '../state/notificationCenter';
import { playSound } from './sound';
import { useSettingsStore } from '../state/settingsStore';
import { useAppStore } from '../state/appStore';
import { toast } from '../components/Toast';
import { translate as t } from './translate';

/** jump to the room a notification was clicked on */
export function openNotification(owner: string, channelId: string): boolean {
  if (useAuthStore.getState().user?.id !== owner) return false;
  const app = useAppStore.getState();
  const dm = app.dms.find((d) => d.id === channelId);
  if (dm && app.blocks.some((b) => b.id === dm.peer.id)) return false;
  if (dm || app.gdms.some((g) => g.id === channelId)) app.openDmChat(channelId);
  else if (app.communities.some((c) => c.channels.some((ch) => ch.id === channelId && ch.type === 'text'))) {
    app.selectChannel(channelId);
  } else return false;
  useNotificationCenter.getState().read(channelId);
  // Let newly mounted conversation scroll after its history component exists.
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('pgv:jump-latest', { detail: channelId })), 0);
  return true;
}

export interface IncomingMessage {
  channelId: string;
  /** community the channel belongs to — drives the per-community mute */
  communityId?: string;
  /** e.g. "topluluk · #genel" or the peer nick */
  title: string;
  nick: string;
  /** body names the current user — plays the louder mention chime */
  mention?: boolean;
}

// Older desktop shells play their own tray chime. Newer shells send the
// tray preference so mentions and muted channels retain their own settings.
const IS_ELECTRON = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent);

export function notifyIncomingMessage(m: IncomingMessage): void {
  const s = useSettingsStore.getState();
  const muted = (!!m.communityId && s.mutedCommunities.includes(m.communityId)) || s.mutedConversations.includes(m.channelId);
  const owner = useAuthStore.getState().user?.id;
  if (!owner) return;
  const app = useAppStore.getState();
  const dm = app.dms.find((d) => d.id === m.channelId);
  if (dm && app.blocks.some((b) => b.id === dm.peer.id)) return;
  useNotificationCenter.getState().add(owner, m);
  const trayMuted = document.hidden && IS_ELECTRON && document.documentElement.dataset.traySound !== 'on';
  if (!muted && !trayMuted) playSound(m.mention ? 'mention' : 'message');

  const room = dm ? inboxCopy[useI18nStore.getState().locale].message : m.title;
  const summary = t(m.mention ? 'toast.mentionedBy' : 'toast.messageFrom', { nick: m.nick, room });
  toast.info(summary);

  if (
    s.desktopOn &&
    document.hidden &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      const n = new Notification(m.title, {
        body: summary,
        tag: m.channelId,
        silent: true,
      });
      n.onclick = (): void => {
        window.focus();
        openNotification(owner, m.channelId);
      };
    } catch {
      // some platforms throw on malformed/duplicate tags — the chime already played
    }
  }
}
