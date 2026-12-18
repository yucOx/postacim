import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import { Check, File as FileIcon, Paperclip, Pencil, SendHorizontal, Timer, X } from 'lucide-react';
import { useT } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/store';
import { fileTooLarge, MAX_ATTACHMENT_MB } from '../lib/fileshare';
import { formatBytes } from '../lib/format';
import { TTL_OPTIONS } from '../lib/ttl';
import { TTL_OFF, useTtlStore } from '../state/ttlStore';
import { toast } from './Toast';

export default function Composer({
  send,
  sendFile,
  sending,
  placeholder,
  disabled = false,
  onTyping,
  channelId,
  editing = null,
  edit,
  onCancelEdit,
}: {
  send: (body: string) => Promise<void>;
  /** dosya ekli gönderim — verilirse ataç düğmesi çıkar (edit modunda gizli) */
  sendFile?: (file: { name: string; mime: string; bytes: Uint8Array }) => Promise<void>;
  sending: boolean;
  placeholder: string;
  disabled?: boolean;
  /** fired (throttled) while the user types — typing indicator relay */
  onTyping?: () => void;
  /** kanal/DM id — verilirse kaybolan-mesaj TTL seçici gösterilir */
  channelId?: string;
  /** düzenleme hedefi — doluyken Composer edit modundadır (ham plaintext preload) */
  editing?: { id: number; body: string } | null;
  /** edit modunda Enter/gönder çağırır; başarıda parent editing'i temizler */
  edit?: (body: string) => Promise<void>;
  onCancelEdit?: () => void;
}) {
  const { t } = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // aşamadaki dosya: seçilince çip basılır, gönder tuşu sendFile'a gider
  const [staged, setStaged] = useState<{ name: string; mime: string; bytes: Uint8Array } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);

  // TTL seçici: kanal/DM başına hatırlanır (ttlStore + localStorage)
  const [ttlOpen, setTtlOpen] = useState(false);
  const ttlRef = useRef<HTMLDivElement>(null);
  const ttl = useTtlStore((s) => (channelId ? (s.ttl[channelId] ?? TTL_OFF) : TTL_OFF));
  const setTtl = useTtlStore((s) => s.setTtl);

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

  const resize = (): void => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  // edit modu: hedef değişince mevcut gövde preload edilir, odak + imleç sona
  const editId = editing?.id ?? 0;
  useEffect(() => {
    if (!editing) return;
    setText(editing.body);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(editing.body.length, editing.body.length);
      resize();
    });
    // yalnızca hedef id görebiliriz — body'si aynı id içinde değişmez
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  const cancelEdit = (): void => {
    setText('');
    requestAnimationFrame(resize);
    onCancelEdit?.();
  };

  // dosya seçimi: tavan üstü istemcide reddedilir (sunucu 413'le savunur),
  // geçerli olan aşama çipine alınır — gönder tuşu artık sendFile'a gider
  const onPick = (e: ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files?.[0];
    e.target.value = ''; // aynı dosya tekrar seçilebilsin
    if (!f) return;
    void (async () => {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (fileTooLarge(bytes)) {
        toast.error(t('composer.tooLarge', { max: MAX_ATTACHMENT_MB }));
        return;
      }
      setStaged({ name: f.name || 'file', mime: f.type || 'application/octet-stream', bytes });
    })();
  };

  const submit = async (): Promise<void> => {
    const body = text.trim();
    if ((!body && !staged) || sending || disabled) return;
    setError(null);
    // ekli gönderim: dosya sendFile'a gider; yazılı metin kutuda kalır (ek
    // gönderildikten sonra ayrı gönderilebilir). Hata düşerse ek aşamada kalır.
    if (!editing && staged) {
      const file = staged;
      try {
        await sendFile?.(file);
        setStaged(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('composer.sendError'));
      }
      return;
    }
    try {
      setText('');
      requestAnimationFrame(resize);
      if (editing) await edit?.(body);
      else await send(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('composer.sendError'));
      setText(body);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // IME kompozisyon ortasındaki Enter metni göndermesin (ja/ko/zh girişi)
    if (e.nativeEvent.isComposing) return;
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
    <div className="px-4 pb-4">
      {error && <p role="alert" className="mb-1 text-xs text-stamp-400">{error}</p>}
      {editing && (
        // ReplyBar deseninde üst çubuk: ne düzenlendiğini söyler + tek tuş iptal
        <div className="mb-1 flex items-center gap-2 rounded border border-brass-600/50 bg-night-800 px-2.5 py-1.5">
          <Pencil size={13} className="shrink-0 text-brass-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-xs text-paper-300">{t('message.editing')}</span>
          <button
            onClick={cancelEdit}
            className="rounded p-0.5 text-paper-500 transition-colors hover:text-paper-100"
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
            {staged.name}
            <span className="ml-1.5 font-mono text-paper-500">{formatBytes(staged.bytes.length)}</span>
          </span>
          <button
            onClick={() => setStaged(null)}
            className="rounded p-0.5 text-paper-500 transition-colors hover:text-paper-100"
            title={t('composer.remove')}
            aria-label={t('composer.remove')}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        {sendFile && !editing && (
          <>
            <input ref={fileInputRef} type="file" className="hidden" onChange={onPick} aria-hidden tabIndex={-1} />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
              title={t('composer.attach')}
              aria-label={t('composer.attach')}
              className={`shrink-0 rounded border p-2 transition-colors ${
                staged
                  ? 'border-brass-500/70 bg-night-800 text-lamp-400'
                  : 'border-night-700 bg-night-900 text-paper-500 hover:border-stamp-500/70 hover:text-stamp-400'
              }`}
            >
              <Paperclip size={15} />
            </button>
          </>
        )}
        {channelId && !editing && (
          <div ref={ttlRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setTtlOpen((v) => !v)}
              disabled={disabled}
              title={t('ttl.menu')}
              aria-label={t('ttl.menu')}
              aria-expanded={ttlOpen}
              className={`rounded border p-2 transition-colors ${
                ttl > TTL_OFF
                  ? 'border-brass-500/70 bg-night-800 text-lamp-400'
                  : 'border-night-700 bg-night-900 text-paper-500 hover:border-stamp-500/70 hover:text-stamp-400'
              }`}
            >
              <Timer size={15} />
            </button>
            {ttlOpen && (
              <div className="animate-seal-in absolute bottom-full left-0 z-20 mb-1 w-36 rounded-md border border-night-700 bg-night-900 p-1 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)]">
                {ttlOption(TTL_OFF, 'ttl.off')}
                {TTL_OPTIONS.map((o) => ttlOption(o.seconds, o.key))}
              </div>
            )}
          </div>
        )}
        <textarea
          ref={areaRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            resize();
            if (onTyping && e.target.value.trim() && Date.now() - lastTyping.current > 2500) {
              lastTyping.current = Date.now();
              onTyping();
            }
          }}
          onKeyDown={onKey}
          rows={1}
          // kanal/DM değişince Composer yeniden monte edilir (key) — odak buraya döner
          autoFocus
          placeholder={placeholder}
          disabled={disabled}
          aria-label={t('composer.ariaWrite')}
          className="input max-h-40 flex-1 resize-none py-2.5 leading-relaxed"
        />
        <button
          onClick={() => void submit()}
          disabled={disabled || sending || (!text.trim() && !staged)}
          aria-label={editing ? t('message.edit') : t('composer.send')}
          title={editing ? t('message.edit') : t('composer.sendTitle')}
          className="btn-lamp !h-10 !w-10 shrink-0 !p-0"
        >
          <SendHorizontal size={17} />
        </button>
      </div>
    </div>
  );
}