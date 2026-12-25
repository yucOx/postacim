import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, KeyboardEvent, ReactNode } from 'react';
import { Mic, Check, File as FileIcon, Paperclip, Pencil, SendHorizontal, Smile, Timer, X } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import { useI18nStore, type MessageKey } from '../i18n/store';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB, encryptedAttachmentSize, type FileDraft } from '../lib/fileshare';
import { formatBytes } from '../lib/format';
import { detectMention, type MentionHit } from '../lib/mention';
import { TTL_OPTIONS } from '../lib/ttl';
import { TTL_OFF, useTtlStore } from '../state/ttlStore';
import EmojiPicker from './EmojiPicker';
import Avatar from './Avatar';
import { toast } from './Toast';
import { useAuthStore } from '../state/authStore';
import { clearDrafts, draftKey, sendDraft, updateDraft, useDrafts } from '../state/drafts';
import { recording } from '../i18n/recording';
import Modal from './Modal';
import Recorder from './VoiceNote';

const MediaLibrary = lazy(() => import('./MediaLibrary'));

const stopDraftCleanup = useAuthStore.subscribe((next, prev) => {
  if (next.user?.id !== prev.user?.id || (prev.status === 'authed' && next.status !== 'authed')) clearDrafts();
});
if (import.meta.hot) import.meta.hot.dispose(stopDraftCleanup);

export default function Composer({
  send,
  sendFile,
  sending,
  placeholder,
  disabled = false,
  onTyping,
  onTypingStop,
  channelId,
  scope,
  threadId,
  editing = null,
  edit,
  onCancelEdit,
  mentionMembers,
}: {
  send: (body: string) => Promise<void>;
  /** dosya ekli gönderim — verilirse ataç düğmesi çıkar (edit modunda gizli) */
  sendFile?: (file: FileDraft) => Promise<void>;
  sending: boolean;
  placeholder: string;
  disabled?: boolean;
  /** fired (throttled) while the user types — typing indicator relay */
  onTyping?: () => void;
  onTypingStop?: () => void;
  /** Conversation identifier for in-memory drafts and the TTL selector. */
  channelId: string;
  scope: 'channel' | 'dm';
  threadId?: number;
  /** düzenleme hedefi — doluyken Composer edit modundadır (ham plaintext preload) */
  editing?: { id: number; body: string } | null;
  /** edit modunda Enter/gönder çağırır; başarıda parent editing'i temizler */
  edit?: (body: string) => Promise<void>;
  onCancelEdit?: () => void;
  /** @ tamamlama bağlamı — kimler önerilecek (community üyeleri / DM peer /
   *  gDM üyeleri, kendisi hariç). Boşsa veya verilmezse öneri çıkmaz. */
  mentionMembers?: { id: string; nick: string }[];
}) {
  const { t } = useT();
  const userId = useAuthStore((s) => s.user?.id);
  const key = draftKey(userId ?? '', scope, channelId, threadId);
  const draft = useDrafts((s) => s.entries.get(key));
  const [editedText, setEditedText] = useState('');
  const text = editing ? editedText : draft?.text ?? '';
  const setText = (value: string) => {
    if (editing) setEditedText(value);
    else if (userId) updateDraft(key, value);
  };
  const [error, setError] = useState<string | null>(null);
  // aşamadaki dosya: seçilince çip basılır, gönder tuşu sendFile'a gider
  const [staged, setStaged] = useState<FileDraft | null>(null);
  const copy = recording[useI18nStore(s => s.locale)];
  const [picker, setPicker] = useState<'voice' | 'media' | null>(null);
  const selection = useRef(0);
  useLayoutEffect(() => {
    setPicker(null);
    setStaged(null);
    return () => { selection.current++; };
  }, [key]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingRepeatTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const typingActive = useRef(false);

  const stopTyping = (): void => {
    if (!typingActive.current) return;
    typingActive.current = false;
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    if (typingRepeatTimer.current) clearInterval(typingRepeatTimer.current);
    typingStopTimer.current = undefined;
    typingRepeatTimer.current = undefined;
    onTypingStop?.();
  };

  const noteTyping = (): void => {
    if (!onTyping) return;
    if (!typingActive.current) {
      typingActive.current = true;
      onTyping();
      typingRepeatTimer.current = setInterval(onTyping, 1500);
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(stopTyping, 1500);
  };

  useEffect(() => () => stopTyping(), []);

  // TTL seçici: kanal/DM başına hatırlanır (ttlStore + localStorage)
  const [ttlOpen, setTtlOpen] = useState(false);
  const ttlRef = useRef<HTMLDivElement>(null);
  const ttl = useTtlStore((s) => (channelId ? (s.ttl[channelId] ?? TTL_OFF) : TTL_OFF));
  const setTtl = useTtlStore((s) => s.setTtl);

  // emoji seçici: gülüş düğmesiyle açılır, seçim imleç konumuna eklenir
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiRef = useRef<HTMLDivElement>(null);

  // @ tamamlama: imlecin bulunduğu @kelime + klavyede işaretli satır
  const [mention, setMention] = useState<MentionHit | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);

  // picker must survive the pointer leaving it — outside click or Escape closes
  useEffect(() => {
    if (!ttlOpen) return;
    const onDown = (e: PointerEvent): void => {
      if (!ttlRef.current?.contains(e.target as Node)) setTtlOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') setTtlOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ttlOpen]);

  // emoji seçici — TTL popover'ıyla aynı kapanış sözleşmesi
  useEffect(() => {
    if (!emojiOpen) return;
    const onDown = (e: PointerEvent): void => {
      if (!emojiRef.current?.contains(e.target as Node)) setEmojiOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') setEmojiOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [emojiOpen]);

  const resize = (): void => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (!el.value) return;
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  // Reflow after a panel resize, including when a draft becomes one line again.
  useLayoutEffect(resize, [text]);
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // edit modu: hedef değişince mevcut gövde preload edilir, odak + imleç sona
  const editId = editing?.id ?? 0;
  useEffect(() => {
    setEditedText(editing?.body ?? '');
    if (!editing) return;
    setMention(null); // preload edilen gövdede eski öneri açık kalmasın
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(editing.body.length, editing.body.length);
    });
    // yalnızca hedef id görebiliriz — body'si aynı id içinde değişmez
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  const cancelEdit = (): void => {
    setMention(null);
    onCancelEdit?.();
  };

  // dosya seçimi: tavan üstü istemcide reddedilir (sunucu 413'le savunur),
  // geçerli olan aşama çipine alınır — gönder tuşu artık sendFile'a gider
  const stageFile = async (f: File, note?: FileDraft['note']) => {
    if (f.size > MAX_ATTACHMENT_BYTES) {
      toast.error(t('composer.tooLarge', { max: MAX_ATTACHMENT_MB }));
      return;
    }
    if (encryptedAttachmentSize(f.size) > MAX_ATTACHMENT_BYTES) {
      toast.error(t('composer.tooLargePadded', { max: MAX_ATTACHMENT_MB }));
      return;
    }
    const token = ++selection.current;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (token !== selection.current) return;
      setStaged({ name: f.name || 'file', mime: f.type || 'application/octet-stream', bytes, note });
      setPicker(null);
      areaRef.current?.focus();
    } catch { toast.error(t('chat.fileFallback')); }
  };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) void stageFile(f);
  };
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const item = Array.from(e.clipboardData.items).find((entry) => entry.kind === 'file');
    const file = item?.getAsFile();
    if (!file || !sendFile || editing) return;
    e.preventDefault();
    void stageFile(file);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (!sendFile || editing || disabled) return;
    if (Array.from(e.dataTransfer.items).some((item) => item.kind === 'file')) e.preventDefault();
  };
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    if (!sendFile || editing || disabled) return;
    const file = Array.from(e.dataTransfer.files)[0];
    if (!file) return;
    e.preventDefault();
    void stageFile(file);
  };

  // emoji seçimi: imleç konumuna eklenir (değerin sonuna değil), seçici kapanır
  const insertEmoji = (emoji: string): void => {
    const el = areaRef.current;
    const pos = el?.selectionStart ?? text.length;
    setText(text.slice(0, pos) + emoji + text.slice(pos));
    setEmojiOpen(false);
    setMention(null);
    requestAnimationFrame(() => {
      const c = pos + emoji.length;
      el?.focus();
      el?.setSelectionRange(c, c);
    });
  };

  // @ tamamlama: imleç @kelimenin içindeyse öneri durumu güncellenir
  const updateMention = (value: string, caret: number): void => {
    const hit = mentionMembers?.length ? detectMention(value, caret) : null;
    setMention(hit);
    if (!hit || hit.query !== mention?.query) setMentionIdx(0);
  };

  // filtre: önce başharf eşleşmesi (küçük-büyük duyarsız), sonra içerir; 8 satır
  const mentionList = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const starts: { id: string; nick: string }[] = [];
    const includes: { id: string; nick: string }[] = [];
    for (const m of mentionMembers ?? []) {
      const n = m.nick.toLowerCase();
      if (n.startsWith(q)) starts.push(m);
      else if (n.includes(q)) includes.push(m);
    }
    return [...starts, ...includes].slice(0, 8);
  }, [mention, mentionMembers]);
  // liste daralınca işaret satır taşmasın
  const mentionActive = mentionIdx < mentionList.length ? mentionIdx : 0;

  // seçim: [start, end) aralığı @nick + boşlukla değişir, imleç ardından
  const applyMention = (nick: string): void => {
    if (!mention) return;
    const hit = mention;
    setText(text.slice(0, hit.start) + '@' + nick + ' ' + text.slice(hit.end));
    setMention(null);
    setMentionIdx(0);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      const c = hit.start + nick.length + 2;
      el?.focus();
      el?.setSelectionRange(c, c);
    });
  };

  const submit = async (): Promise<void> => {
    const body = text.trim();
    if ((!body && (editing || !staged)) || sending || draft?.sending || disabled) return;
    setError(null);
    // ekli gönderim: dosya sendFile'a gider; yazılı metin kutuda kalır (ek
    // gönderildikten sonra ayrı gönderilebilir). Hata düşerse ek aşamada kalır.
    if (!editing && staged) {
      const file = staged;
      try {
        await sendFile?.(file);
        setStaged(current => current === file ? null : current);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('composer.sendError'));
      }
      return;
    }
    try {
      setMention(null);
      if (editing) await edit?.(body);
      else await sendDraft(key, send);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('composer.sendError'));
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // IME kompozisyon ortasındaki Enter metni göndermesin (ja/ko/zh girişi)
    if (e.nativeEvent.isComposing) return;
    // emoji seçici açıksa Escape yalnız onu kapatsın (edit iptali değil)
    if (e.key === 'Escape' && emojiOpen) {
      e.preventDefault();
      setEmojiOpen(false);
      return;
    }
    // @ önerisi açıksa: oklar gezer, Enter seçer, Escape kapatır
    if (mentionList.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((mentionActive + 1) % mentionList.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((mentionActive - 1 + mentionList.length) % mentionList.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        applyMention(mentionList[mentionActive]!.nick);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    // edit modunda Escape iptal eder (Discord deseni)
    if (e.key === 'Escape' && editing) {
      e.preventDefault();
      cancelEdit();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const ttlOption = (seconds: number, key: MessageKey): ReactNode => (
    <button
      key={key}
      type="button"
      onClick={() => {
        if (channelId) setTtl(channelId, seconds);
        setTtlOpen(false);
      }}
      className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-night-800 ${
        ttl === seconds ? 'text-lamp-400' : 'text-paper-300'
      }`}
    >
      {t(key)}
      {ttl === seconds && <Check size={12} aria-hidden />}
    </button>
  );

  return (
    <div className="compose-wrap" onDragOver={onDragOver} onDrop={onDrop}>
      {error && <p role="alert" className="mb-1 text-xs text-stamp-400">{error}</p>}
      {editing && (
        // ReplyBar deseninde üst çubuk: ne düzenlendiğini söyler + tek tuş iptal
        <div className="mb-1 flex items-center gap-2 rounded border border-brass-600/50 bg-night-800 px-2.5 py-1.5">
          <Pencil size={13} className="shrink-0 text-brass-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-xs text-paper-300">{t('message.editing')}</span>
          <button
            onClick={cancelEdit}
            className="ui-tool"
            title={t('message.cancelEdit')}
            aria-label={t('message.cancelEdit')}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {staged && !editing && (
        // aşama çipi: eki hatırlatır, tek tuşla kaldırılır
        <div className="mb-1 flex w-fit max-w-full items-center gap-2 rounded border border-brass-600/50 bg-night-800 px-2.5 py-1.5" aria-label={t('composer.attached')}>
          <FileIcon size={13} className="shrink-0 text-brass-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-xs text-paper-300" title={staged.name}>
            {staged.note ? copy.title : staged.name}
            <span className="ml-1.5 font-mono text-paper-500">{formatBytes(staged.bytes.length)}</span>
          </span>
          <button
            onClick={() => setStaged(null)}
            className="ui-tool"
            title={t('composer.remove')}
            aria-label={t('composer.remove')}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {picker && !editing && !disabled && sendFile && (
        <Modal title={picker === 'voice' ? copy.title : copy.gallery} onClose={() => setPicker(null)}>
          {picker === 'voice' ? <Recorder onPick={stageFile}/> : <>
            <button type="button" className="btn-ghost mb-3 w-full" onClick={() => fileInputRef.current?.click()}>
              <Paperclip size={16}/> {t('composer.attach')}
            </button>
            {text.trim() && <button type="button" className="btn-ghost mb-3 w-full" onClick={() => setPicker('voice')}>
              <Mic size={16}/> {copy.title}
            </button>}
            <Suspense fallback={<div className="h-28 animate-pulse rounded-xl bg-night-800" />}>
              <MediaLibrary onPick={stageFile}/>
            </Suspense>
          </>}
        </Modal>
      )}
      <div className="compose-box">
        {sendFile && !editing && (
          <>
            <input ref={fileInputRef} type="file" className="hidden" onChange={onPick} aria-hidden tabIndex={-1} />
            <button
              type="button"
              onClick={() => setPicker('media')}
              disabled={disabled}
              title={t('composer.attach') + ' · ' + copy.gallery} aria-haspopup="dialog"
              aria-label={t('composer.attach')}
              className="ui-tool" data-active={!!staged}
            >
              <Paperclip size={18} />
            </button>
          </>
        )}
        <div className="min-w-0 flex-1">
          <textarea
            ref={areaRef}
            autoComplete="off"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (e.target.value.trim()) noteTyping();
              else stopTyping();
              // IME kompozisyon sırasında öneri tetiklenmez
              if (!(e.nativeEvent as InputEvent).isComposing) {
                updateMention(e.target.value, e.target.selectionStart ?? 0);
              }
            }}
            // ok/home/end ile imleç taşınınca öneri kelimesi yeniden çözülür;
            // Enter/Escape keyup'ı bilinçli atlanır (gönderim/iptal sonrası
            // eski değerle popup yeniden açılmasın)
            onKeyUp={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') return;
              if (e.nativeEvent.isComposing) return;
              updateMention(areaRef.current?.value ?? text, areaRef.current?.selectionStart ?? 0);
            }}
            onClick={(e) => updateMention(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKey}
            onPaste={onPaste}
            rows={1}
            // kanal/DM değişince Composer yeniden monte edilir (key) — odak buraya döner
            autoFocus={window.matchMedia('(pointer: fine)').matches}
            placeholder={placeholder}
            disabled={disabled}
            aria-label={t('composer.ariaWrite')}
            className="compose-text"
          />
          {mentionList.length > 0 && (
            // @ öneri listesi — yazma alanının üstünde, seçici/plate ailesi
            <div
              role="listbox"
              aria-label={t('composer.mentionAria')}
              className="animate-seal-in absolute bottom-full left-0 z-20 mb-1 w-64 max-h-[35dvh] max-w-full overflow-y-auto rounded-md border border-night-700 bg-night-950/95 p-1 shadow-lg"
            >
              {mentionList.map((m, i) => (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={i === mentionActive}
                  // mousedown default'u (odak kaybı) engellenir — imleç yazma
                  // alanında kalır, seçim [start, end) aralığına yazılır
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMention(m.nick);
                  }}
                  className={`flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm transition-colors ${
                    i === mentionActive ? 'bg-night-800 text-paper-50' : 'text-paper-300 hover:bg-night-800'
                  }`}
                >
                  <Avatar userId={m.id} label={m.nick} size={20} />
                  <span className="min-w-0 truncate">
                    <span className="text-paper-500">@</span>
                    {m.nick}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        {/* emoji seçici — edit modunda da yazılabilir (ataç/TTL gibi kapanmaz) */}
        <div ref={emojiRef} className="shrink-0">
          <button
            type="button"
            onClick={() => setEmojiOpen((v) => !v)}
            disabled={disabled}
            title={t('composer.emojiBtn')}
            aria-label={t('composer.emojiBtn')}
            aria-expanded={emojiOpen}
            className="ui-tool" data-active={emojiOpen}
          >
            <Smile size={18} />
          </button>
          {emojiOpen && (
            <EmojiPicker onPick={insertEmoji} className="animate-seal-in absolute bottom-full right-0 z-20 mb-2 max-w-full" />
          )}
        </div>
        {channelId && !editing && (
          <div ref={ttlRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setTtlOpen((v) => !v)}
              disabled={disabled}
              title={t('ttl.menu')}
              aria-label={t('ttl.menu')}
              aria-expanded={ttlOpen}
              className="ui-tool" data-active={ttl > TTL_OFF}
            >
              <Timer size={18} />
            </button>
            {ttlOpen && (
              <div className="animate-seal-in absolute bottom-full right-0 z-20 mb-1 w-36 rounded-md border border-night-700 bg-night-900 p-1 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)]">
                {ttlOption(TTL_OFF, 'ttl.off')}
                {TTL_OPTIONS.map((o) => ttlOption(o.seconds, o.key))}
              </div>
            )}
          </div>
        )}
        {sendFile && !editing && !staged && !text.trim() ? (
          <button type="button" className="btn-lamp compose-send" disabled={disabled || sending || !!draft?.sending}
            title={copy.title} aria-label={copy.title} onClick={() => setPicker('voice')}>
            <Mic size={19}/>
          </button>
        ) : <button
          onClick={() => void submit()}
          disabled={disabled || sending || !!draft?.sending || (!text.trim() && (!!editing || !staged))}
          aria-label={editing ? t('message.edit') : t('composer.send')}
          title={editing ? t('message.edit') : t('composer.sendTitle')}
          className="btn-lamp compose-send"
        >
          <SendHorizontal size={19} />
        </button>}
      </div>
    </div>
  );
}
