import { VoicePlayer } from './VoiceNote';
import Modal from './Modal';
import EmojiPicker from './EmojiPicker';
import type { LibraryAction } from './MessageLibrary';
import ChatImage from './ChatImage';
import MessageContextMenu, { type MenuAnchor } from './MessageContextMenu';
import { useEffect, useState } from 'react';
import type { DisplayMessage } from '../state/chatStore';
import { useChatStore } from '../state/chatStore';
import { formatDay, formatBytes, formatTime, nickColor, sameDay } from '../lib/format';
import { renderMarkdown } from '../lib/markdown';
import { toast } from './Toast';
import { amSender } from '../state/chatStore';
import { useAuthStore } from '../state/authStore';
import { QUICK_EMOJIS } from '../lib/reactions';
import { FILE_MARKER, downloadAttachment, fileSnippet, parseFileBody, scopeOf, type FileMeta } from '../lib/fileshare';
import { ApiError } from '../api/client';
import { useAppStore } from '../state/appStore';
import type { MsgScope } from '../crypto/message';
import { MoreHorizontal, CornerDownRight, Copy, Download, EyeOff, File as FileIcon, Pencil, Reply, Smile, Trash2 } from 'lucide-react';
import Avatar from './Avatar';
import UserCard from './UserCard';
import { Postmark } from './Brand';
import { useT } from '../i18n/I18nProvider';

// dosya zarfı kartı: resim → çözülüp inline önizleme (tıkla tam boy), diğerleri
// → isim + boyut + indir düğmesi. Önizleme object URL'i mount'ta kurulur,
// unmount'ta revoke edilir; indirme akışta yeniden indirip çözer.
// Retention (bootstrap'tan): süre dolmuşsa "ek süresi doldu" görünümü — indir
// yok, kalan süre dolmuşsa önden yaşlanır; GET 404 de aynı görünüme düşer.
function FileAttachment({ scope, meta, keyB64, sentAt }: { scope: MsgScope; meta: FileMeta; keyB64: string; sentAt: number }) {
  const { t } = useT();
  const retentionDays = useAppStore((s) => s.attachmentRetentionDays);
  const isImage = meta.mime.startsWith('image/');
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  // retention 0 = süresiz → gösterge/yaşlanma yok (bootstrap sözleşmesi)
  const daysLeft =
    retentionDays > 0
      ? Math.ceil((sentAt + retentionDays * 86_400_000 - Date.now()) / 86_400_000)
      : null;
  const agedOut = daysLeft !== null && daysLeft <= 0;

  useEffect(() => {
    if ((!isImage && !meta.note) || agedOut || expired) return;
    let objectUrl: string | null = null;
    let alive = true;
    void downloadAttachment(scope, meta, keyB64)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        // 404 = blob sunucuda yok → retention doldu (veya kaskad silindi);
        // diğer hatalar (ağ/çözme) sıradan başarısızlık
        if (e instanceof ApiError && e.status === 404) setExpired(true);
        else setFailed(true);
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // meta.id benzersiz ek kimliği — yeniden indirme yalnız ek değişince
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, meta.id, agedOut, expired]);

  const save = (): void => {
    void downloadAttachment(scope, meta, keyB64)
      .then((blob) => {
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u;
        a.download = meta.name;
        a.click();
        // tarayıcı indirmeyi başlatana dek yaşat, sonra bırak
        setTimeout(() => URL.revokeObjectURL(u), 10_000);
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) setExpired(true);
        else toast.error(t('chat.fileFallback'));
      });
  };

  // resim: önizleme (hata/süre dolumu düştüyse karta geri)
  if ((isImage || meta.note) && !failed && !expired && !agedOut) {
    if (url && meta.note) return <VoicePlayer src={url} note={meta.note} onError={() => setFailed(true)} />;
    if (url) {
      return (
        <ChatImage src={url} name={meta.name} />
      );
    }
    return (
      <div className="flex h-24 w-48 animate-pulse items-center justify-center rounded border border-night-700 bg-night-800/60" aria-hidden />
    );
  }

  // süre dolduysa indir düğmesi yok — zarf kalır, ek öldü
  if (expired || agedOut) {
    return (
      <div className="flex w-fit max-w-full items-center gap-2.5 rounded-md border border-night-700 bg-night-800/60 px-3 py-2 opacity-80">
        <FileIcon size={18} className="shrink-0 text-paper-500" aria-hidden />
        <div className="min-w-0">
          <p className="truncate text-sm text-paper-400" title={meta.name}>{meta.name}</p>
          <p className="text-[10px] italic text-paper-500">{t('chat.attachmentExpired')}</p>
        </div>
      </div>
    );
  }

  // kart: mime ikonu + isim + boyut (+ kalan gün) + indir
  return (
    <div className="flex w-fit max-w-full items-center gap-2.5 rounded-md border border-night-700 bg-night-800 px-3 py-2">
      <FileIcon size={18} className="shrink-0 text-brass-400" aria-hidden />
      <div className="min-w-0">
        <p className="truncate text-sm text-paper-100" title={meta.name}>{meta.name}</p>
        <p className="shrink-0 font-mono text-[11px] text-paper-500">
          {formatBytes(meta.size)}
          {daysLeft !== null && <span className="ml-1.5">· {t('chat.attachmentRemaining', { n: daysLeft })}</span>}
        </p>
      </div>
      <button
        type="button"
        onClick={save}
        title={t('chat.download')}
        aria-label={`${t('chat.download')} — ${meta.name}`}
        className="btn-ghost !h-8 !w-8 shrink-0 !p-0"
      >
        <Download size={14} />
      </button>
    </div>
  );
}

// own-nick highlight: split on the nick (case-insensitive, regex-escaped) and
// wrap matches in a mention pill — plain text for everything else
function renderBodyWithMentions(body: string, nick: string): React.ReactNode[] {
  const escaped = nick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return body.split(new RegExp(`(${escaped})`, 'gi')).map((part, i) =>
    part.toLowerCase() === nick.toLowerCase() ? (
      <span key={i} className="rounded-sm bg-lamp-500/25 px-0.5 font-semibold text-lamp-300">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

// mesaj gövdesi: markdown renderer (lib/markdown.ts) — URL'ler tıklanır bağlantı
// (Discord kuralı), sıradan kısımlar mention pill'i alır

interface Props {
  libraryActions?: () => LibraryAction[];
  m: DisplayMessage;
  prev: DisplayMessage | null;
  /** snippet of the replied-to message (same channel, same list) */
  replyBody?: string | null;
  /** undefined in contexts without reaction rights (none today) */
  onToggleReaction?: (emoji: string, mine: boolean) => void;
  /** right-click menu actions — menu renders only when these are provided */
  onReply?: () => void;
  onReact?: (emoji: string) => void;
  /** düzenleme — yalnız kendi, silinmemiş ve okunabilir satırlarda görünür */
  onEdit?: () => void;
  canDeleteAll?: boolean;
  onDeleteForMe?: () => void;
  onDeleteAll?: () => void;
}

export default function MessageRow({ libraryActions, m, prev, replyBody, onToggleReaction, onReply, onReact, onEdit, canDeleteAll, onDeleteForMe, onDeleteAll }: Props) {
  const { t } = useT();
  if (m.system) return <div className="py-2 text-center text-xs italic text-paper-500">{m.body}</div>;
  const sealAt = useChatStore((s) => s.sealAt[m.id]);
  const grouped =
    prev !== null && prev.senderId === m.senderId && m.sentAt - prev.sentAt < 5 * 60_000 && sameDay(prev.sentAt, m.sentAt);
  const color = nickColor(m.nick);
  // fresh seal: the postmark thunked on when this message arrived (own messages)
  const fresh = !!sealAt && Date.now() - sealAt < 5_000;
  const own = amSender(m);
  const myNick = useAuthStore((s) => s.user?.nick);
  const [userCard, setUserCard] = useState(false);
  const [emojiPanel, setEmojiPanel] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<MenuAnchor | null>(null);
  const openMenu = (event: React.MouseEvent): void => {
    const target = event.target as HTMLElement;
    // Keep browser link, selected text and input actions available.
    if (target.closest('[role="dialog"], a, input, textarea') || target.ownerDocument.getSelection()?.toString()) return;
    event.preventDefault();
    const origin = target.closest<HTMLElement>('button') ?? event.currentTarget as HTMLElement;
    const rect = origin.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    setCtxMenu({ x: keyboard ? rect.left : event.clientX, y: keyboard ? rect.bottom : event.clientY, origin });
  };

  const item = (label: string, icon: React.ReactNode, danger: boolean, fn: () => void, disabled = false, title?: string): React.ReactNode => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      title={title}
      onClick={() => {
        setCtxMenu(null);
        fn();
      }}
      className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors ${
        disabled ? 'cursor-not-allowed text-paper-500 opacity-60' :
        danger ? 'text-stamp-400 hover:bg-stamp-500 hover:text-white' : 'text-paper-300 hover:bg-night-700 hover:text-paper-50'
      }`}
    >
      {icon}
      {label}
    </button>
  );

  const readable = !m.deleted && m.body !== null;
  // dosya zarfı: markdown DEĞİL dosya kartı basılır; kopyala/düzenle gizli
  const file = readable && m.body!.startsWith(FILE_MARKER) ? parseFileBody(m.body!) : null;

  return (
    <div className={`message-line group flex gap-3 px-4 ${grouped ? 'py-0.5' : 'pt-3 pb-0.5'}`} tabIndex={-1} onContextMenu={openMenu}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
        const origin = event.target as HTMLElement;
        if (origin.closest('[role="dialog"], [role="menu"], a, input, textarea')) return;
        event.preventDefault();
        const rect = origin.getBoundingClientRect();
        setCtxMenu({ x: rect.left, y: rect.bottom, origin });
      }}>
      <div className="w-9 shrink-0">
        {!grouped && (
          <button
            onClick={() => setUserCard(true)}
            data-testid="message-sender-profile"
            className="shrink-0 rounded-sm transition-transform hover:scale-105"
            title={t('message.userCardTitle', { name: m.nick })}
            aria-label={t('message.userCardAria', { name: m.nick })}
          >
            <Avatar userId={m.senderId} label={m.nick} size={36} />
          </button>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {m.replyTo && (
          <button type="button" disabled={!replyBody}
            className="mb-0.5 flex max-w-full items-center gap-1 text-left text-xs text-paper-500 enabled:hover:text-paper-100 enabled:hover:underline"
            onClick={event => {
              const doc = event.currentTarget.ownerDocument;
              const target = doc.getElementById(`msg-${m.replyTo!.id}`);
              if (!target) return;
              const reduced = doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
              target.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
              target.querySelector<HTMLElement>('.message-line')?.focus({ preventScroll: true });
              if (!reduced) target.animate([{ backgroundColor: 'var(--color-lamp-100)' }, { backgroundColor: 'transparent' }], 1800);
            }}>
            <CornerDownRight size={11} className="shrink-0 text-brass-500" aria-hidden />
            <span className="truncate">
              <span className="font-semibold" style={{ color: nickColor(m.replyTo.nick) }}>
                {m.replyTo.nick}
              </span>
              {replyBody ? t('message.replySnippet', { body: fileSnippet(replyBody).slice(0, 90) }) : t('message.deletedSnippet')}
            </span>
          </button>
        )}
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <button
              onClick={() => setUserCard(true)}
              className="min-w-0 truncate text-sm font-semibold transition-opacity hover:opacity-80"
              style={{ color }}
            >
              {m.nick}
            </button>
            {m.senderUnverified && (
              <span className="text-[10px] text-paper-500" title={t('message.senderUnverified')}>
                {t('message.senderUnverified')}
              </span>
            )}
            {/* client clock wins: the server-forged sent_at stays cosmetic-only */}
            <span className="shrink-0 font-mono text-[11px] text-paper-500">{formatTime(m.clientSentAt ?? m.sentAt)}</span>
            {m.editedAt != null && (
              <span
                className="font-mono text-[10px] italic text-paper-500/70"
                title={`${formatDay(m.editedAt)} ${formatTime(m.editedAt)}`}
              >
                {t('message.edited')}
              </span>
            )}
            {own && (
              <span
                className={`text-brass-500 ${fresh ? 'animate-stamp' : ''}`}
                title={t('message.sealTitle')}
              >
                <Postmark />
              </span>
            )}
          </div>
        )}
        {m.body === null ? (
          <p className="flex items-center gap-1.5 text-sm italic text-paper-500">
            {t('message.undecryptable')}
          </p>
        ) : file ? (
          <FileAttachment scope={scopeOf(m.channelId)} meta={file.meta} keyB64={file.key} sentAt={m.sentAt} />
        ) : (
          <div className="space-y-1 text-sm leading-relaxed text-paper-100 [overflow-wrap:anywhere]">
            {renderMarkdown(m.body!, { plain: (t) => (myNick ? renderBodyWithMentions(t, myNick) : t) })}
          </div>
        )}
        {m.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                onClick={() => onToggleReaction?.(r.emoji, r.me)}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition-colors ${
                  r.me
                    ? 'border-lamp-500/70 bg-lamp-100/60 text-lamp-300'
                    : 'border-night-600 bg-night-800 text-paper-300 hover:border-brass-600'
                }`}
                title={r.me ? t('message.reactUndo') : t('message.reactAdd')}
                aria-pressed={r.me}
              >
                {r.emoji}
                <span className="font-mono text-[10px]">{r.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <button type="button" className="message-more" aria-haspopup="menu" aria-expanded={!!ctxMenu}
        title={t('delete.actions')} aria-label={t('delete.actions')}
        onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCtxMenu({ x: rect.right - 256, y: rect.bottom, origin: e.currentTarget });
        }}>
        <MoreHorizontal size={17} />
      </button>
      {emojiPanel && onReact && (
        <Modal title={t('delete.react')} onClose={() => setEmojiPanel(false)}>
          <EmojiPicker className="max-w-full" onPick={emoji => { setEmojiPanel(false); onReact(emoji); }} />
        </Modal>
      )}
      {ctxMenu && (
        <MessageContextMenu anchor={ctxMenu} onClose={() => setCtxMenu(null)}>
          {libraryActions?.().map(action => <div key={action.label} role="none">{item(action.label, action.icon, false, action.run)}</div>)}
          {onReact && readable && item(t('composer.moreEmojis'), <Smile size={16} />, false, () => setEmojiPanel(true))}
          {onReply && item(t('message.ctxReply'), <Reply size={16} />, false, onReply)}
          {onReact && readable && (
            <div role="group" aria-label={t('delete.react')} className="grid grid-cols-6 gap-0.5 rounded-xl bg-night-800 p-1">
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  role="menuitem"
                  tabIndex={-1}
                  type="button"
                  onClick={() => {
                    setCtxMenu(null);
                    onReact(emoji);
                  }}
                  className="min-h-9 rounded-lg text-base hover:bg-night-600"
                  aria-label={t('message.reactAria', { emoji })}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          {readable && !file &&
            item(t('message.ctxCopy'), <Copy size={16} />, false, async () => {
              try {
                await navigator.clipboard.writeText(m.body!);
                toast.success(t('message.copied'));
              } catch {
                toast.error(t('common.failed'));
              }
            })}
          {onEdit && own && readable && !file && item(t('message.edit'), <Pencil size={16} />, false, onEdit)}
          <div className="my-1 h-px bg-night-700" aria-hidden />
          {onDeleteForMe && item(t('message.ctxDeleteForMe'), <EyeOff size={16} />, true, onDeleteForMe)}
          {canDeleteAll && onDeleteAll && item(t('message.ctxDeleteAll'), <Trash2 size={16} />, true, onDeleteAll)}
        </MessageContextMenu>
      )}
      {userCard && <UserCard userId={m.senderId} nick={m.nick} onClose={() => setUserCard(false)} />}
    </div>
  );
}
