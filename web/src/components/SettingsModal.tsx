import ShortcutSettings from './ShortcutSettings';
import { shortcutCopy } from '../i18n/shortcuts';
import ThemePicker from './ThemePicker';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Ban,
  Bell,
  BellOff,
  Check,
  Fingerprint,
  KeyRound,
  Keyboard,
  MonitorUp,
  Monitor,
  Play,
  RefreshCcw,
  ShieldCheck,
  Trash2,
  User,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import Avatar from './Avatar';
import ProfileModal from './ProfileModal';
import CallQualityPicker from './CallQualityPicker';
import { DeviceSettingsBlock } from './DeviceMenu';
import { playSound } from '../lib/sound';
import { useSettingsStore, pttKeyLabel, type SoundKey } from '../state/settingsStore';
import { useVoiceStore } from '../state/voiceStore';
import { useMessageDelayStore, type MessageDelay } from '../state/messageDelayStore';
import { useProfileCoalesceStore } from '../state/profileCoalesceStore';
import { useI18nStore } from '../i18n/store';
import { LOCALES, LOCALE_LABEL, LOCALE_FLAG, type Locale } from '../i18n/types';
import { useT } from '../i18n/I18nProvider';
import { readDesktopVersion } from '../lib/appVersion';
import { useAuthStore } from '../state/authStore';
import { useAppStore } from '../state/appStore';
import { api } from '../api/client';
import { useSecurityStore } from '../state/securityStore';
import { useDeviceStore, parseQrInvitePayload, type DeviceInfo, type QrClaim, type QrInvite, type QrStatus } from '../state/deviceStore';
import { useBackupStore } from '../state/backupStore';
import { wsSend } from '../ws/socket';
import { newDhEphemeral } from '../crypto/dhratchet';
import { encodeDhUpdatePayload } from '../lib/dhupdate';
import { generateMnemonic, quizPositions } from '../crypto/bip39';
import { deviceUnlockSupported, hasDeviceUnlock } from '../crypto/devicekey';
import { sasEmoji } from '../lib/sas';
import { generateIdentity, generateSignIdentity, sealIdentityBlob } from '../crypto/identity';
import { b64, unb64 } from '../crypto/bytes';
import { shortFingerprint } from '../crypto/fingerprint';
import { sodium } from '../crypto/sodium';
import { encode as encodeQr } from 'uqr';
import {
  deriveDeviceAuthKeypair,
  generateDeviceSecret,
  openDeviceTransfer,
  deriveLinkSas,
  sealDeviceTransfer,
  sealLinkedIdentityBlob,
  type DeviceTransferContext,
} from '../crypto/deviceTransfer';

type Tab = 'account' | 'security' | 'devices' | 'notifications' | 'media' | 'shortcuts';
export function KeylogStatus({ unavailable, warning, text }: { unavailable: boolean; warning: string | null; text: string }): React.ReactNode {
  if (warning) return <p role="alert" className="mt-1 text-xs text-red-300">{warning}</p>;
  if (unavailable) return <p role="status" className="mt-1 text-xs text-paper-400">{text}</p>;
  return <p className="mt-1 text-xs text-lamp-300">—</p>;
}
const sha256Hex = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).map((b) => b.toString(16).padStart(2, '0')).join('');

/** Kapsamlı ayarlar: Hesap (profil özet + anahtar defteri durumu), Güvenlik
 *  (passkey, kurtarma ifadesi, şifre değiştir), Bildirimler (ses, masaüstü,
 *  dil). Header'daki ⚙️ butonu bu modalı açar. Passkey yönetimi aynı
 *  zamanda ProfileModal'da da var — iki yol erişim, sıfır gizli alan. */
export default function SettingsModal({ onClose, initialTab = 'account' }: { onClose: () => void; initialTab?: Tab }): React.ReactNode {
  const { t } = useT();
  const desktopVersion = readDesktopVersion(typeof window === 'undefined' ? undefined : window);
  const [tab, setTab] = useState<Tab>(initialTab);
  const baseId = useId();
  const shortcuts = shortcutCopy[useI18nStore(s => s.locale)];
  const tabs = [
    { id: 'account', icon: User, content: <AccountTab /> },
    { id: 'security', icon: ShieldCheck, content: <SecurityTab /> },
    { id: 'devices', icon: Monitor, content: <DevicesTab /> },
    { id: 'notifications', icon: Bell, content: <NotificationsTab /> },
    { id: 'media', icon: Video, content: <MediaTab /> },
    { id: 'shortcuts', icon: Keyboard, content: <ShortcutSettings /> },
  ] as const;
  const moveTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex(({ id }) => id === tab);
    let next: number;
    switch (e.key) {
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      case 'ArrowLeft':
      case 'ArrowUp': next = (index + tabs.length - 1) % tabs.length; break;
      case 'ArrowRight':
      case 'ArrowDown': next = (index + 1) % tabs.length; break;
      default: return;
    }
    e.preventDefault();
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    setTab(tabs[next]!.id);
  };
  return (
    <Modal title={t('settings.title')} onClose={onClose} wide>
      <div className="flex h-[min(680px,78dvh)] min-h-0 flex-col gap-4 overflow-hidden md:flex-row">
        <div
          role="tablist"
          aria-label={t('settings.title')}
          aria-orientation="vertical"
          onKeyDown={moveTab}
          className="grid grid-cols-2 content-start gap-1 border-b border-night-700 pb-3 sm:grid-cols-3 md:sticky md:top-14 md:w-44 md:shrink-0 md:grid-cols-1 md:self-start md:border-r md:border-b-0 md:pr-3"
        >
          {tabs.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${baseId}-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`${baseId}-panel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              className="flex min-h-11 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs text-paper-300 transition-colors hover:bg-night-700 hover:text-paper-50 aria-selected:bg-lamp-100 aria-selected:font-semibold aria-selected:text-lamp-300 md:text-sm"
            >
              <Icon size={16} className="shrink-0" aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]">{id === 'shortcuts' ? shortcuts.title : t(`settings.tabs.${id}`)}</span>
            </button>
          ))}
        </div>
        {tabs.map(({ id, content }) => (
          <div
            key={id}
            role="tabpanel"
            tabIndex={0}
            id={`${baseId}-panel-${id}`}
            aria-labelledby={`${baseId}-tab-${id}`}
            hidden={tab !== id}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-xl [overflow-wrap:anywhere]"
          >
            {tab === id && content}
          </div>
        ))}
      </div>
      {desktopVersion && <p className="mt-3 text-center text-[11px] text-paper-500">{t('settings.version', { version: desktopVersion })}</p>}
    </Modal>
  );
}

// ---------- Hesap sekmesi ----------

function AccountTab(): React.ReactNode {
  const { t } = useT();
  const user = useAuthStore((s) => s.user);
  const persistentSession = useAuthStore((s) => s.persistentSession);
  const setPersistentSession = useAuthStore((s) => s.setPersistentSession);
  const [persistentBusy, setPersistentBusy] = useState(false);
  const [persistentError, setPersistentError] = useState(false);
  const keylogStamp = useSecurityStore((s) => s.keylogStamp);
  const keylogWarning = useSecurityStore((s) => s.keylogWarning);
  const keylogUnavailable = useSecurityStore((s) => s.keylogUnavailable);
  const locale = useI18nStore((s) => s.locale);
  const setLocale = useI18nStore((s) => s.setLocale);
  const presenceHidden = useAppStore((s) => s.presenceHidden);
  const setPresenceHidden = useAppStore((s) => s.setPresenceHidden);
  const [presenceErr, setPresenceErr] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-night-600 bg-night-800 p-3">
        {user && <Avatar userId={user.id} label={user.nick} size={46} />}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-paper-50">{user?.nick}</div>
          <p className="mt-1 text-xs text-paper-400">{t('settings.account.profileHint')}</p>
        </div>
        <button type="button" onClick={() => setProfileOpen(true)} className="btn-ghost min-h-10 max-sm:w-full">
          {t('settings.account.profileBtn')}
        </button>
      </div>
      <ThemePicker />
      <div className="rounded-xl border border-night-700 bg-night-850 p-3 text-sm">
        <div className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">{t('settings.security.keepSessionTitle')}</div>
        <p className="mt-1 text-xs text-paper-400">{t('settings.security.keepSessionHint')}</p>
        {persistentError && <p role="alert" className="mt-1 text-xs text-red-300">{t('common.failed')}</p>}
        <button type="button" className={`btn-ghost mt-2 !text-xs ${persistentSession ? '!border-lamp-500/70 !text-lamp-300' : ''}`} aria-pressed={persistentSession} disabled={persistentBusy}
          onClick={() => { setPersistentBusy(true); setPersistentError(false); void setPersistentSession(!persistentSession).catch(() => setPersistentError(true)).finally(() => setPersistentBusy(false)); }}>
          {persistentSession ? t('settings.security.keepSessionOn') : t('settings.security.keepSessionOff')}
        </button>
      </div>
      <div className="rounded-xl border border-night-700 bg-night-850 p-3 text-sm">
        <div className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('presence.title')}
        </div>
        <p className="mt-0.5 text-xs text-paper-500">{t('presence.hint')}</p>
        {presenceErr && <p role="alert" className="mt-1 text-xs text-red-300">{t('presence.saveFail')}</p>}
        <button
          type="button"
          onClick={() => {
            setPresenceErr(false);
            void setPresenceHidden(!presenceHidden).catch(() => setPresenceErr(true));
          }}
          aria-pressed={presenceHidden}
          className={`btn-ghost mt-2 !text-xs ${presenceHidden ? '!border-lamp-500/70 !text-lamp-300' : ''}`}
        >
          {presenceHidden ? t('presence.hidden') : t('presence.visible')}
        </button>
      </div>
      <div className="rounded-xl border border-night-700 bg-night-850 p-3 text-sm">
        <div className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('settings.account.keylogTitle')}
        </div>
        {keylogWarning ? (
          <KeylogStatus unavailable={keylogUnavailable} warning={keylogWarning} text={t('common.keylogUnavailable')} />
        ) : keylogUnavailable ? (
          <KeylogStatus unavailable={keylogUnavailable} warning={keylogWarning} text={t('common.keylogUnavailable')} />
        ) : (
          <p className="mt-1 text-xs text-lamp-300">
            {keylogStamp ? t('settings.account.keylogOk') : '—'}
          </p>
        )}
      </div>
      {/* dil — kullanıcı kimliğinin yaşadığı sekmede arar (Bildirimler'den taşındı) */}
      <div className="flex flex-col gap-1">
        <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('settings.language')}
        </span>
        <span className="text-xs text-paper-500">{t('settings.languageHint')}</span>
        <div className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
          {LOCALES.map((l) => (
            <LocaleRow key={l} code={l} active={locale === l} onPick={setLocale} />
          ))}
        </div>
      </div>
      {profileOpen && (
        <ProfileModalInline onClose={() => setProfileOpen(false)} />
      )}
    </div>
  );
}

// ProfileModal'ı içeri gömüyoruz — Hesap sekmesinden "Profili düzenle"
// basınca ProfileModal açılır, kapatınca Hesap sekmesine döner.
function ProfileModalInline({ onClose }: { onClose: () => void }): React.ReactNode {
  return <ProfileModal onClose={onClose} />;
}

// ---------- Güvenlik sekmesi ----------

function SecurityTab(): React.ReactNode {
  const { t } = useT();
  const [section, setSection] = useState<'main' | 'recovery' | 'password'>('main');
  if (section === 'recovery') return <RecoveryInline onBack={() => setSection('main')} />;
  if (section === 'password') return <PasswordInline onBack={() => setSection('main')} />;
  return (
    <div className="flex flex-col gap-3">
      <PasskeyBlock />
      <AccountLockBlock />
      <BackupBlock />
      <MessageDelayBlock />
      <ProfileCoalesceBlock />
      <hr className="border-night-700" />
      <DhIdBlock />
      <BlockedBlock />
      <button
        type="button"
        onClick={() => setSection('recovery')}
        className="flex items-center gap-2.5 rounded border border-night-700 bg-night-900 px-3 py-2 text-left transition-colors hover:border-brass-600"
      >
        <ShieldCheck size={16} className="text-paper-500" />
        <span className="flex-1">
          <span className="block text-sm text-paper-100">{t('settings.security.recoveryBtn')}</span>
          <span className="block text-xs text-paper-500">{t('settings.security.recoveryHint')}</span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => setSection('password')}
        className="flex items-center gap-2.5 rounded border border-night-700 bg-night-900 px-3 py-2 text-left transition-colors hover:border-brass-600"
      >
        <KeyRound size={16} className="text-paper-500" />
        <span className="flex-1">
          <span className="block text-sm text-paper-100">{t('settings.security.passwordBtn')}</span>
          <span className="block text-xs text-paper-500">{t('settings.security.passwordHint')}</span>
        </span>
      </button>
    </div>
  );
}

function BackupBlock(): React.ReactNode {
  const { t } = useT();
  const exportBackup = useBackupStore((s) => s.exportBackup);
  const restore = useBackupStore((s) => s.restoreToCurrentAccount);
  const busy = useBackupStore((s) => s.busy);
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const valid = passphrase.length >= 12 || passphrase.trim().split(/\s+/).filter(Boolean).length >= 4;

  const download = async (): Promise<void> => {
    setError(null);
    if (!valid || passphrase !== repeat) { setError(t('settings.security.backupPassphraseMismatch')); return; }
    try {
      const text = await exportBackup(passphrase);
      const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `postacim-${Date.now()}.pgvbackup`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e instanceof Error ? e.message : t('settings.security.backupFailed')); }
  };

  const restoreFile = async (file: File): Promise<void> => {
    setError(null);
    try { await restore(passphrase, await file.text()); }
    catch (e) { setError(e instanceof Error ? e.message : t('settings.security.backupFailed')); }
  };

  return (
    <div className="rounded border border-night-700 bg-night-900 px-3 py-2">
      <div className="text-sm text-paper-100">{t('settings.security.backupTitle')}</div>
      <p className="mt-0.5 text-xs text-paper-500">{t('settings.security.backupHint')}</p>
      <div className="mt-2 grid gap-2">
        <input className="input" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder={t('settings.security.backupPassphrase')} />
        <input className="input" type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} placeholder={t('settings.security.backupPassphraseRepeat')} />
        <p className={`text-xs ${valid ? 'text-lamp-300' : 'text-paper-500'}`}>{t('settings.security.backupPolicy')}</p>
        <p className="text-xs text-amber-300">{t('settings.security.backupRecoveryWarning')}</p>
        <p className="text-xs text-paper-500">{t('settings.security.backupThreat')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-lamp !text-xs" disabled={busy} onClick={() => void download()}>{t('settings.security.backupExport')}</button>
          <button type="button" className="btn-ghost !text-xs" disabled={busy || !valid} onClick={() => fileRef.current?.click()}>{t('settings.security.backupRestore')}</button>
          <input ref={fileRef} hidden type="file" accept=".pgvbackup,application/octet-stream" onChange={(e) => { const file = e.target.files?.[0]; if (file) void restoreFile(file); e.currentTarget.value = ''; }} />
        </div>
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      </div>
    </div>
  );
}

function MessageDelayBlock(): React.ReactNode {
  const { t } = useT();
  const delay = useMessageDelayStore((s) => s.delay);
  const setDelay = useMessageDelayStore((s) => s.setDelay);
  const options: { value: MessageDelay; label: string }[] = [
    { value: 0, label: t('settings.security.messageDelayOff') },
    { value: 1000, label: t('settings.security.messageDelayLight') },
    { value: 5000, label: t('settings.security.messageDelayBalanced') },
  ];
  return (
    <div className="rounded border border-night-700 bg-night-900 px-3 py-2">
      <div className="text-sm text-paper-100">{t('settings.security.messageDelayTitle')}</div>
      <p className="mt-0.5 text-xs text-paper-500">{t('settings.security.messageDelayHint')}</p>
      <div className="mt-2 flex flex-wrap gap-1">
        {options.map((option) => (
          <button key={option.value} type="button" onClick={() => setDelay(option.value)}
            className={`btn-ghost !text-xs ${delay === option.value ? '!border-lamp-500/70 !text-lamp-300' : ''}`}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ProfileCoalesceBlock(): React.ReactNode {
  const { t } = useT();
  const enabled = useProfileCoalesceStore((s) => s.enabled);
  const setEnabled = useProfileCoalesceStore((s) => s.setEnabled);
  return (
    <div className="rounded border border-night-700 bg-night-900 px-3 py-2">
      <div className="text-sm text-paper-100">{t('settings.security.profileCoalesceTitle')}</div>
      <p className="mt-0.5 text-xs text-paper-500">{t('settings.security.profileCoalesceHint')}</p>
      <button type="button" aria-pressed={enabled} onClick={() => setEnabled(!enabled)}
        className={`btn-ghost mt-2 !text-xs ${enabled ? '!border-lamp-500/70 !text-lamp-300' : ''}`}>
        {enabled ? t('settings.security.profileCoalesceOn') : t('settings.security.profileCoalesceOff')}
      </button>
    </div>
  );
}

function PasskeyBlock(): React.ReactNode {
  const { t } = useT();
  const enrollDeviceUnlock = useAuthStore((s) => s.enrollDeviceUnlock);
  const removeDeviceUnlock = useAuthStore((s) => s.removeDeviceUnlock);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [active, setActive] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfigured, setPinConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!(await deviceUnlockSupported())) {
        if (alive) setSupported(false);
        return;
      }
      if (!alive) return;
      setSupported(true);
      setActive(await hasDeviceUnlock());
    })();
    return () => {
      alive = false;
    };
  }, []);

  const onToggle = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (active) await removeDeviceUnlock();
      else await enrollDeviceUnlock();
      setActive(!active);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('deviceLock.fail'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-night-700 bg-night-850 p-3">
      <div className="flex items-start gap-2.5">
        <Fingerprint size={18} className="mt-0.5 shrink-0 text-lamp-500" />
        <div className="flex-1">
          <div className="text-sm text-paper-100">{t('settings.security.passkeyTitle')}</div>
          <p className="mt-0.5 text-xs text-paper-400">
            {t('settings.security.passkeyHint')}
          </p>
        </div>
      </div>
      {supported === false && (
        <p className="mt-2 text-xs text-paper-400">{t('settings.security.passkeyUnsupported')}</p>
      )}
      {supported && (
        <div className="mt-3 flex items-center gap-2">
          <span
            className={`rounded px-1.5 py-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em] ${
              active ? 'bg-lamp-100 text-lamp-300' : 'bg-night-700 text-paper-500'
            }`}
          >
            {active ? t('settings.on') : t('settings.off')}
          </span>
          <span className="flex-1 text-xs text-paper-300">
            {active ? t('settings.security.passkeyOn') : t('settings.security.passkeyOff')}
          </span>
          <button
            type="button"
            onClick={() => void onToggle()}
            disabled={busy}
            className={active ? 'btn-ghost !text-xs' : 'btn-lamp !text-xs'}
          >
            {busy ? '…' : active ? t('settings.security.passkeyRemove') : t('settings.security.passkeyEnroll')}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded border border-stamp-500/60 bg-stamp-100 px-2 py-1 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function AccountLockBlock(): React.ReactNode {
  const { t } = useT();
  const getStatus = useAuthStore((s) => s.getAccountLockStatus);
  const setup = useAuthStore((s) => s.setupAccountLock);
  const change = useAuthStore((s) => s.changeAccountPin);
  const remove = useAuthStore((s) => s.removeAccountLock);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'setup' | 'change' | 'remove' | null>(null);
  const [password, setPassword] = useState('');
  const [oldPin, setOldPin] = useState('');
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState<number | null>(null);
  const refresh = async (): Promise<void> => {
    const status = await getStatus();
    setConfigured(status.configured);
    if (status.locked_until && status.locked_until > Date.now()) setCooldown(Math.ceil((status.locked_until - Date.now()) / 1000));
    else setCooldown(null);
  };
  useEffect(() => { void refresh().catch(() => setConfigured(false)); }, [getStatus]);
  useEffect(() => {
    if (cooldown == null) return;
    const timer = window.setInterval(() => setCooldown((s) => s && s > 0 ? s - 1 : null), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown != null]);
  const submit = async (): Promise<void> => {
    if (mode !== 'remove' && pin !== repeat) { setError(t('settings.security.accountLockPinMismatch')); return; }
    setBusy(true); setError(null);
    try {
      if (mode === 'setup') await setup(pin, password);
      else if (mode === 'change') await change(oldPin, pin);
      else if (mode === 'remove') await remove(pin);
      await refresh();
      setMode(null); setPassword(''); setOldPin(''); setPin(''); setRepeat('');
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 429) { await refresh(); setError(t('settings.security.accountLockCooldown', { seconds: cooldown ?? 30 })); }
      else setError(t('settings.security.accountLockWrong'));
    } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-night-700 bg-night-850 p-3">
      <div className="flex items-start gap-2.5">
        <KeyRound size={18} className="mt-0.5 shrink-0 text-lamp-500" />
        <div className="flex-1">
          <div className="text-sm text-paper-100">{t('settings.security.accountLockTitle')}</div>
          <p className="mt-0.5 text-xs text-paper-400">{t('settings.security.accountLockHint')}</p>
        </div>
        {configured !== null && <span className="text-xs text-paper-400">{configured ? t('settings.security.accountLockConfigured') : t('settings.security.accountLockNotConfigured')}</span>}
      </div>
      {cooldown != null && cooldown > 0 && <p role="alert" className="mt-2 text-xs text-red-300">{t('settings.security.accountLockCooldown', { seconds: cooldown })}</p>}
      {!mode && configured === false && <button type="button" className="btn-lamp mt-3 !text-xs" onClick={() => setMode('setup')}>{t('settings.security.accountLockSetup')}</button>}
      {!mode && configured === true && <div className="mt-3 flex gap-2"><button type="button" className="btn-ghost !text-xs" onClick={() => setMode('change')}>{t('settings.security.accountLockChange')}</button><button type="button" className="btn-ghost !text-xs" onClick={() => setMode('remove')}>{t('settings.security.accountLockRemove')}</button></div>}
      {mode && <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        {mode === 'setup' && <input className="input" type="password" inputMode="numeric" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('settings.security.accountLockPassword')} autoFocus />}
        {mode === 'change' && <input className="input" type="password" inputMode="numeric" value={oldPin} onChange={(e) => setOldPin(e.target.value)} placeholder={t('settings.security.accountLockOldPin')} autoFocus />}
        <input className="input" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} placeholder={mode === 'remove' ? t('settings.security.accountLockOldPin') : t('settings.security.accountLockNewPin')} minLength={6} maxLength={8} />
        {mode !== 'remove' && <input className="input" type="password" inputMode="numeric" value={repeat} onChange={(e) => setRepeat(e.target.value)} placeholder={t('settings.security.accountLockPinRepeat')} minLength={6} maxLength={8} />}
        <p className="text-xs text-paper-500">{t('settings.security.accountLockPolicy')}</p>
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
        <div className="flex gap-2"><button type="submit" disabled={busy} className="btn-lamp flex-1 !text-xs">{busy ? t('settings.security.accountLockBusy') : t('settings.security.accountLockSubmit')}</button><button type="button" className="btn-ghost !text-xs" onClick={() => { setMode(null); setError(null); }}>{t('call.cancel')}</button></div>
      </form>}
    </div>
  );
}

// Faz 5d — self-update: ele geçirilme şüphesinde yeni bir DH anahtarı üretilip
// tüm DM/grup DM/kanal bağlamlarına Ed25519 imzalı dh_update duyurusu olarak
// yayınlanır (WS opak relay). Alıcılar doğrulayıp TOFU pin'ler — duyuru
// sonrasındaki DH adımları eski (ele geçirilmiş) cihazın anahtarına bağlı kalmaz.
function DhIdBlock(): React.ReactNode {
  const { t } = useT();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const publish = (): void => {
    setBusy(true);
    setError(null);
    try {
      const auth = useAuthStore.getState();
      if (!auth.user || !auth.signPrivateKey) throw new Error(t('settings.security.dhIdNoSignKey'));
      const app = useAppStore.getState();
      const targets = [
        ...app.dms.map((d) => ({ id: d.id, version: d.key_version })),
        ...app.gdms.map((g) => ({ id: g.id, version: g.key_version })),
        ...app.communities.flatMap((c) => c.channels.map((ch) => ({ id: ch.id, version: ch.key_version }))),
      ];
      // tek taze ephemeral, tüm bağlamlarda aynı kimlik — karşı tarafın pin'i
      // tutarlı olur; private yarım duyurulan an atılır (asla kaydedilmez)
      const pub = newDhEphemeral().publicKey;
      const updateCounter = Number(localStorage.getItem('pgv.dhupdate.counter') ?? '0') + 1;
      localStorage.setItem('pgv.dhupdate.counter', String(updateCounter));
      for (const tg of targets) {
        wsSend({
          type: 'dh_update',
          channel_id: tg.id,
          payload: encodeDhUpdatePayload(
            tg.id,
            tg.version,
            pub,
            auth.signPrivateKey,
            auth.deviceId ? { senderId: auth.user.id, deviceId: auth.deviceId, counter: updateCounter } : undefined,
          ),
        });
      }
      setSent(targets.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.security.dhIdFail'));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="rounded-xl border border-night-700 bg-night-850 p-3">
      <div className="flex items-start gap-2.5">
        <RefreshCcw size={18} className="mt-0.5 shrink-0 text-lamp-500" />
        <div className="flex-1">
          <div className="text-sm text-paper-100">{t('settings.security.dhIdTitle')}</div>
          <p className="mt-0.5 text-xs text-paper-400">{t('settings.security.dhIdHint')}</p>
        </div>
      </div>
      {sent != null && (
        <p className="mt-2 rounded border border-lamp-500/60 bg-lamp-100/40 px-2 py-1 text-xs text-lamp-300">
          {t('settings.security.dhIdDone', { count: sent })}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded border border-stamp-500/60 bg-stamp-100 px-2 py-1 text-xs text-red-300">
          {error}
        </p>
      )}
      <button type="button" onClick={() => setConfirming(true)} disabled={busy} className="btn-ghost mt-3 !text-xs">
        {t('settings.security.dhIdBtn')}
      </button>
      {confirming && (
        <DhIdConfirm
          onConfirm={publish}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

// hedef sayısı onay metninde görünür — ne yayinlanacağı onaydan önce bellidir
function DhIdConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }): React.ReactNode {
  const { t } = useT();
  const app = useAppStore.getState();
  const count =
    app.dms.length + app.gdms.length + app.communities.reduce((n, c) => n + c.channels.length, 0);
  return (
    <ConfirmDialog
      title={t('settings.security.dhIdConfirmTitle')}
      message={t('settings.security.dhIdConfirmMsg', { count })}
      confirmLabel={t('settings.security.dhIdBtn')}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

// Engellenenler listesi — blok tek yönlü (yalnız kendi engellediklerin).
// Kaldırma anında etkili: tekrar arkadaşlık isteği gönderilebilir hale gelir
// (DM anahtarları yok olmadıysa eski sohbet de yeniden açılır).
function BlockedBlock(): React.ReactNode {
  const { t } = useT();
  const blocks = useAppStore((s) => s.blocks);
  const unblockUser = useAppStore((s) => s.unblockUser);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onUnblock = async (userId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await unblockUser(userId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-night-700 bg-night-850 p-3">
      <div className="flex items-start gap-2.5">
        <Ban size={18} className="mt-0.5 shrink-0 text-stamp-400" />
        <div className="flex-1">
          <div className="text-sm text-paper-100">{t('settings.blockedTitle')}</div>
          <p className="mt-0.5 text-xs text-paper-400">{t('settings.blockedHint')}</p>
        </div>
      </div>
      {blocks.length === 0 ? (
        <p className="mt-2 text-xs text-paper-400">{t('settings.blockedEmpty')}</p>
      ) : (
        <div className="mt-2 flex flex-col gap-1">
          {blocks.map((b) => (
            <div key={b.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm">
              <span className="flex-1 truncate text-paper-300">{b.nick}</span>
              <button
                type="button"
                onClick={() => void onUnblock(b.id)}
                disabled={busy}
                className="btn-ghost !px-2 !py-0.5 !text-xs"
                title={t('settings.blockedUnblockOf', { name: b.nick })}
              >
                <X size={11} className="inline" />
                {t('settings.blockedUnblock')}
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded border border-stamp-500/60 bg-stamp-100 px-2 py-1 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

// Kurtarma ifadesi — Shell'teki RecoveryModal'ın iç mantığı (aynı 3 faz)
function RecoveryInline({ onBack }: { onBack: () => void }): React.ReactNode {
  const { t } = useT();
  const setupRecovery = useAuthStore((s) => s.setupRecovery);
  const reauthenticate = useAuthStore((s) => s.reauthenticate);
  const getAccountLockStatus = useAuthStore((s) => s.getAccountLockStatus);
  const [phase, setPhase] = useState<'show' | 'quiz' | 'done'>('show');
  const [words, setWords] = useState<string[] | null>(null);
  useEffect(() => {
    void generateMnemonic().then(setWords);
  }, []);
  const [quiz] = useState(() => quizPositions());
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfigured, setPinConfigured] = useState(false);
  useEffect(() => { void getAccountLockStatus().then((s) => setPinConfigured(s.configured)).catch(() => setPinConfigured(false)); }, [getAccountLockStatus]);
  const quizOk =
    !!words && quiz.every((i) => (answers[i] ?? '').trim().toLowerCase() === words[i]?.toLowerCase());

  const download = (): void => {
    if (!words) return;
    const txt =
      `postacim kurtarma ifadesi\n\n${words.join(' ')}\n\n` +
      `Bu 12 kelime hesabını geri getiren tek şeydir. Kimselerle paylaşma,\n` +
      `ekran görüntüsü alma. Kağıda yaz, kilitli bir yerde sakla.\n`;
    const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'postacim-kurtarma.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const finish = async (): Promise<void> => {
    if (!words) return;
    setBusy(true);
    setError(null);
    try {
      if (!currentPassword) throw new Error(t('recovery.currentPasswordRequired'));
      await reauthenticate(currentPassword);
      await setupRecovery(words, pinConfigured ? pin : undefined);
      setPhase('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('recovery.fail'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 self-start text-xs text-paper-500 transition-colors hover:text-paper-200"
        title={t('recovery.backToWords')}
      >
        <X size={12} /> {t('settings.tabs.security')}
      </button>
      {phase === 'show' && (
        <>
          <p className="text-xs text-paper-500">{t('recovery.intro')}</p>
          <div className="grid grid-cols-3 gap-1.5">
            {(words ?? Array.from({ length: 12 }, () => '…')).map((w, i) => (
              <div
                key={i}
                className="flex items-baseline gap-1 rounded-sm border border-brass-700/40 bg-paper-50 px-1.5 py-1 text-night-950"
              >
                <span className="font-display text-[9px] font-semibold text-brass-700">{i + 1}</span>
                <span className="select-all font-mono text-xs font-medium">{w}</span>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <button onClick={download} className="btn-ghost flex-1">{t('recovery.download')}</button>
            <button onClick={() => setPhase('quiz')} disabled={!words} className="btn-lamp flex-1">
              {t('recovery.savedContinue')}
            </button>
          </div>
        </>
      )}
      {phase === 'quiz' && (
        <>
          <p className="text-sm text-paper-300">{t('recovery.positionsPrompt', { positions: quiz.map((i) => i + 1).join(', ') })}</p>
          {quiz.map((i) => (
            <label key={i} className="flex items-center gap-2 text-sm">
              <span className="w-14 shrink-0 text-paper-500">{t('recovery.wordLabel', { n: i + 1 })}</span>
              <input
                value={answers[i] ?? ''}
                onChange={(e) => setAnswers((a) => ({ ...a, [i]: e.target.value }))}
                className="input font-mono"
                spellCheck={false}
              />
            </label>
          ))}
          <label className="flex flex-col gap-1 text-sm">
            <span>{t('recovery.currentPassword')}</span>
            <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="input" autoComplete="current-password" />
          </label>
          {pinConfigured && (
            <label className="flex flex-col gap-1 text-sm">
              <span>{t('recovery.pin')}</span>
              <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} className="input" />
            </label>
          )}
          <button onClick={() => void finish()} disabled={!quizOk || !currentPassword || (pinConfigured && !pin) || busy} className="btn-lamp">
            {busy ? t('recovery.saving') : t('recovery.save')}
          </button>
          <button onClick={() => setPhase('show')} className="text-xs text-paper-500 transition-colors hover:text-paper-300">
            {t('recovery.backToWords')}
          </button>
        </>
      )}
      {phase === 'done' && (
        <>
          <p className="text-sm text-lamp-300">{t('recovery.success')}</p>
          <button onClick={onBack} className="btn-lamp">{t('recovery.ok')}</button>
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </div>
  );
}

function PasswordInline({ onBack }: { onBack: () => void }): React.ReactNode {
  const { t } = useT();
  const changePassword = useAuthStore((s) => s.changePassword);
  const logout = useAuthStore((s) => s.logout);
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (): Promise<void> => {
    if (newPw !== newPw2) {
      setError(t('settings.security.passwordMismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await changePassword(oldPw, newPw);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 self-start text-xs text-paper-500 transition-colors hover:text-paper-200"
      >
        <X size={12} /> {t('settings.tabs.security')}
      </button>
      {done ? (
        <>
          <p className="text-sm text-lamp-300">{t('settings.security.passwordSuccess')}</p>
          <button onClick={() => void logout().finally(onBack)} className="btn-lamp">
            {t('settings.security.passwordBackToLogin')}
          </button>
        </>
      ) : (
        // form: parola alanında Enter göndersin (form elemanı yoktu, Enter ölüydü)
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && oldPw && newPw.length >= 6) void submit();
          }}
        >
          <input
            type="password"
            autoFocus
            value={oldPw}
            onChange={(e) => setOldPw(e.target.value)}
            placeholder={t('settings.security.passwordOld')}
            className="input"
          />
          <input
            type="password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder={t('settings.security.passwordNew')}
            minLength={6}
            className="input"
          />
          <input
            type="password"
            value={newPw2}
            onChange={(e) => setNewPw2(e.target.value)}
            placeholder={t('settings.security.passwordNewRepeat')}
            minLength={6}
            className="input"
          />
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          <button
            type="submit"
            disabled={busy || !oldPw || newPw.length < 6}
            className="btn-lamp"
          >
            {busy ? t('settings.security.passwordBusy') : t('settings.security.passwordSubmit')}
          </button>
        </form>
      )}
    </div>
  );
}

// ---------- Cihazlar sekmesi ----------

function QrMatrix({ value }: { value: string }): React.ReactNode {
  const qr = encodeQr(value, { ecc: 'M', border: 2 });
  return <div className="mx-auto grid w-fit bg-white p-2" style={{ gridTemplateColumns: `repeat(${qr.size}, 3px)` }} aria-label="QR code">
    {qr.data.flatMap((row, y) => row.map((dark, x) => <span key={`${x}-${y}`} style={{ width: 3, height: 3, backgroundColor: dark ? '#111' : '#fff' }} />))}
  </div>;
}

function ActiveSessions(): React.ReactNode {
  const { t } = useT();
  const auth = useAuthStore();
  const [sessions, setSessions] = useState<{ id: string; label: string; created_at: number; last_active: number; current: boolean }[]>([]);
  const [pending, setPending] = useState<(typeof sessions)[number] | null>(null);
  useEffect(() => { void api<{ sessions: typeof sessions }>('/sessions/active').then(r => setSessions(r.sessions)).catch(() => setSessions([])); }, []);
  const end = async (session: (typeof sessions)[number]): Promise<void> => { if (session.current) { await auth.logout(); return; } await api(`/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' }); setSessions((list) => list.filter((item) => item.id !== session.id)); };
  return <div className="rounded-xl border border-night-700 bg-night-850 p-3 text-sm"><div className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">{t('settings.sessions.title')}</div><p className="mt-1 text-xs text-paper-400">{t('settings.sessions.hint')}</p><div className="mt-2 space-y-1">{sessions.length === 0 ? <p className="text-xs text-paper-500">{t('settings.sessions.empty')}</p> : sessions.map((session) => <div key={session.id} className={`flex items-center gap-2 rounded-lg p-2 ${session.current ? 'border border-lamp-500/50 bg-lamp-100/20' : 'bg-night-800'}`}><div className="min-w-0 flex-1"><div className="truncate font-semibold">{session.label} {session.current && <span className="text-xs text-lamp-300">({t('settings.sessions.current')})</span>}</div><div className="text-[11px] text-paper-500">{new Date(session.created_at).toLocaleString()} · {new Date(session.last_active).toLocaleString()}</div></div><button type="button" className="btn-ghost !text-xs" onClick={() => session.current ? void end(session) : setPending(session)}>{session.current ? t('settings.sessions.logout') : t('settings.sessions.revoke')}</button></div>)}</div>{pending && <ConfirmDialog title={t('settings.sessions.title')} message={t('settings.sessions.confirm')} confirmLabel={t('settings.sessions.revoke')} onCancel={() => setPending(null)} onConfirm={() => { const item = pending; setPending(null); void end(item); }} />}</div>;
}

function DevicesTab(): React.ReactNode {
  const { t } = useT();
  const devices = useDeviceStore((s) => s.devices);
  const pendingLink = useDeviceStore((s) => s.pendingLink);
  const ownLinkInProgress = useDeviceStore((s) => s.ownLinkInProgress);
  const loadDevices = useDeviceStore((s) => s.loadDevices);
  const revokeDevice = useDeviceStore((s) => s.revokeDevice);
  const authPrivateKey = useAuthStore((s) => s.privateKey);
  const authSignPrivateKey = useAuthStore((s) => s.signPrivateKey);
  const startQrInvite = useDeviceStore((s) => s.startQrInvite);
  const qrInvite = useDeviceStore((s) => s.qrInvite);
  const [linkMode, setLinkMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<DeviceInfo | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [qrBusy, setQrBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [qrClaim, setQrClaim] = useState<QrClaim | null>(null);
  const [qrSasEmojis, setQrSasEmojis] = useState<string[] | null>(null);
  const [qrApproval, setQrApproval] = useState<Record<string, unknown> | null>(null);
  const [qrApproving, setQrApproving] = useState(false);
  useEffect(() => {
    if (!qrInvite) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [qrInvite]);

  // QR claim polling: davet aktifken bekleyen joinee'yi ara (3 sn)
  useEffect(() => {
    if (!qrInvite || qrClaim) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const claims = await useDeviceStore.getState().fetchQrClaims();
          const tokenHash = await sha256Hex(qrInvite.invite_token);
          const claim = claims.find((c) => c.token_hash === tokenHash) ?? null;
          if (alive && claim && !qrClaim) setQrClaim(claim);
        } catch { /* polling hataları expiry'ye kadar tolere edilir */ }
      })();
    }, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [qrInvite, qrClaim]);

  // claim geldi → zarf üret + SAS hesapla (zorunlu karşılaştırma adımı)
  useEffect(() => {
    if (!qrClaim || !qrInvite || !authPrivateKey || !authSignPrivateKey || qrSasEmojis) return;
    void (async () => {
      try {
        const tokenHash = await sha256Hex(qrInvite.invite_token);
        const context: DeviceTransferContext = {
          userId: qrInvite.user_id,
          linkToken: tokenHash,
          primaryDeviceId: qrInvite.primary_device_id,
          deviceId: qrClaim.claim_device_id,
          joineeEphemeralPublicKey: unb64(qrClaim.joinee_ephemeral_pub),
          primaryX25519PublicKey: unb64(qrInvite.primary_x25519_public_key),
          blobVersion: 1,
        };
        const envelope = sealDeviceTransfer(generateDeviceSecret(), authPrivateKey, context);
        const sas = deriveLinkSas(tokenHash, context.primaryDeviceId, context.deviceId, b64(context.joineeEphemeralPublicKey), envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad);
        const message = ['postacim/device-qr-link/v1', tokenHash, context.primaryDeviceId, context.deviceId, envelope.ephemeral_pub, envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad].join('\x00');
        const signature = b64(sodium.crypto_sign_detached(new TextEncoder().encode(message), authSignPrivateKey));
        setQrSasEmojis(sas);
        setQrApproval({ version: 1, primary_device_id: context.primaryDeviceId, device_id: context.deviceId, ephemeral_pub: envelope.ephemeral_pub, envelope_nonce: envelope.envelope_nonce, envelope_ciphertext: envelope.envelope_ciphertext, envelope_aad: envelope.envelope_aad, signature });
      } catch (e) {
        setError(e instanceof Error ? e.message : t('settings.devices.provisionFailed'));
      }
    })();
  }, [qrClaim, qrInvite, authPrivateKey, authSignPrivateKey, qrSasEmojis, t]);

  const approveQrClaim = async (): Promise<void> => {
    if (!qrInvite || !qrApproval) return;
    setQrApproving(true);
    try {
      await useDeviceStore.getState().approveQrInvite(qrInvite.invite_token, qrApproval);
      useDeviceStore.getState().clearQr();
      setQrClaim(null);
      setQrSasEmojis(null);
      setQrApproval(null);
      setSuccess(t('settings.devices.qrLinked'));
      await loadDevices();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('settings.devices.provisionFailed'));
    } finally {
      setQrApproving(false);
    }
  };

  const cancelQrInvite = (): void => {
    useDeviceStore.getState().clearQr();
    setQrClaim(null);
    setQrSasEmojis(null);
    setQrApproval(null);
  };

  const [loading, setLoading] = useState(devices.length === 0);
  useEffect(() => {
    if (devices.length) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    void loadDevices().catch(() => {
      if (alive) setError(t('common.failed'));
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [devices.length, loadDevices, t]);

  // primary onay/red modalı otomatik açılır
  useEffect(() => {
    if (pendingLink) setLinkMode(true);
  }, [pendingLink]);

  return (
    <div className="flex flex-col gap-3">
      <ActiveSessions />
      <div className="rounded-xl border border-night-700 bg-night-850 p-3 text-sm">
        <div className="flex items-start gap-2.5">
          <Monitor size={18} className="mt-0.5 shrink-0 text-lamp-500" />
          <div className="flex-1">
            <div className="text-sm text-paper-100">{t('settings.devices.title')}</div>
            <p className="mt-0.5 text-xs text-paper-400">{t('settings.devices.hint')}</p>
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded border border-stamp-500/60 bg-stamp-100 px-2 py-1 text-xs text-red-300">
          {error}
        </p>
      )}
      {success && (
        <p className="rounded border border-lamp-500/60 bg-lamp-100/40 px-2 py-1 text-xs text-lamp-300">
          {success}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        {loading ? (
          <p role="status" className="px-2 py-3 text-center text-sm text-paper-400">{t('shell.loading')}</p>
        ) : devices.length === 0 ? (
          !error && <p className="px-2 py-3 text-center text-xs text-paper-500">{t('settings.devices.noDevices')}</p>
        ) : (
          devices.map((d) => (
            <DeviceRow
              key={d.id}
              device={d}
              onRevoke={(dev) => setRevoking(dev)}
            />
          ))
        )}
      </div>

      <button
        type="button"
        onClick={() => setLinkMode(true)}
        disabled={ownLinkInProgress || busy}
        className="btn-lamp !text-xs"
      >
        {ownLinkInProgress ? t('settings.devices.linkInProgress') : t('settings.devices.linkBtn')}
      </button>
      <button type="button" className="btn-ghost !text-xs" disabled={qrBusy} onClick={() => void (async () => { setQrBusy(true); try { await startQrInvite(); } catch (e) { setError(e instanceof Error ? e.message : t('settings.devices.provisionFailed')); } finally { setQrBusy(false); } })()}>
        {t('settings.devices.qrCreate')}
      </button>
      {qrInvite && <div className="rounded border border-night-700 bg-night-900 p-3 text-xs text-paper-300">
        <p>{t('settings.devices.qrWaiting')}</p>
        <QrMatrix value={JSON.stringify(qrInvite)} />
        <p className="mt-2 text-paper-500">{qrInvite.invite_token}</p>
        <p className="mt-1 text-paper-500">{new Date(Math.max(0, qrInvite.expires_at - now)).toISOString().slice(14, 19)}</p>
        {qrClaim && qrSasEmojis && qrApproval && (
          <div className="mt-3 rounded border border-night-600 bg-night-850 p-2">
            <p className="text-paper-100">{t('settings.devices.qrClaimPending')}</p>
            <p className="mt-2 text-2xl tracking-widest" role="img" aria-label="SAS">{qrSasEmojis.join(' ')}</p>
            <p className="mt-1 text-paper-400">{t('settings.devices.qrSasConfirm')}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn-lamp !text-xs" disabled={qrApproving} onClick={() => void approveQrClaim()}>
                {t('settings.devices.qrApprove')}
              </button>
              <button type="button" className="btn-ghost !text-xs" disabled={qrApproving} onClick={cancelQrInvite}>
                {t('settings.devices.qrCancel')}
              </button>
            </div>
          </div>
        )}
        <button type="button" className="btn-ghost mt-3 !text-xs" onClick={cancelQrInvite}>
          {t('settings.devices.qrCancel')}
        </button>
      </div>}

      {linkMode && (
        <LinkModal
          onClose={() => {
            setLinkMode(false);
            useDeviceStore.getState().setPendingLink(null);
          }}
          onError={(e) => setError(e)}
        />
      )}
      {revoking && (
        <RevokeConfirm
          device={revoking}
          onConfirm={async () => {
            setBusy(true);
            setError(null);
            try {
              await revokeDevice(revoking.id);
              setSuccess(t('settings.devices.revokeDone'));
            } catch (e) {
              setError(e instanceof Error ? e.message : t('settings.devices.revokeFailed'));
            } finally {
              setBusy(false);
              setRevoking(null);
            }
          }}
          onCancel={() => setRevoking(null)}
          busy={busy}
        />
      )}
    </div>
  );
}

function DeviceRow({ device, onRevoke }: { device: DeviceInfo; onRevoke: (d: DeviceInfo) => void }): React.ReactNode {
  const { t } = useT();
  return (
    <div className="flex items-center gap-2.5 rounded border border-night-700 bg-night-900 px-3 py-2">
      <Monitor size={16} className="shrink-0 text-paper-500" />
      <div className="flex-1 text-sm">
        <div className="text-paper-100">
          {device.name}
          {device.is_primary === 1 && (
            <span className="ml-1.5 rounded bg-lamp-100 px-1 py-0.5 font-display text-[9px] font-semibold uppercase tracking-[0.14em] text-lamp-300">
              {t('settings.devices.primary')}
            </span>
          )}
        </div>
        <div className="text-[10px] text-paper-500">
          {shortFingerprint(unb64(device.x25519_public_key))} ·{' '}
          {t('settings.devices.linkedAt', { when: new Date(device.linked_at).toLocaleDateString() })}
        </div>
      </div>
      {device.is_primary !== 1 && (
        <button
          type="button"
          onClick={() => onRevoke(device)}
          className="btn-ghost !text-xs"
          aria-label={t('settings.devices.revokeBtn')}
        >
          <Trash2 size={12} />
        </button>
      )}
    </div>
  );
}

// Primary cihazda: device:link_request WS event'i tetikler, bu modal otomatik
// açılır (pendingLink state). Joinee tarafında: yeni cihaz butonu modal açar,
// yeni keypair üretip sunucuya /devices/link/start gönderir, sonra
// device:link_approved event'ini dinler.
function LinkModal({ onClose, onError }: { onClose: () => void; onError: (e: string) => void }): React.ReactNode {
  const { t } = useT();
  const pendingLink = useDeviceStore((s) => s.pendingLink);
  const approveLink = useDeviceStore((s) => s.approveLink);
  const declineLink = useDeviceStore((s) => s.declineLink);
  const finishLink = useDeviceStore((s) => s.finishLink);
  const auth = useAuthStore.getState();
  const loadBootstrap = useAppStore((s) => s.loadBootstrap);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'waiting' | 'approved' | 'sas' | 'completed'>(
    pendingLink ? 'approved' : 'idle',
  );
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [approved, setApproved] = useState<{ link_token: string; approval: string | Record<string, unknown> } | null>(null);
  const [completed, setCompleted] = useState<string | null>(null);
  // SAS: her iki taraf aynı ephemeral pub'tan aynı 4 emojiyi üretir — iki
  // ekran karşılaştırma deseni (Element çapraz imza doğrulaması gibi).
  // primary için pendingLink.ephemeral_pub, joinee için kendi ürettiği pub.
  const [ephPubB64, setEphPubB64] = useState<string | null>(() => {
    // remount kurtarması: linking sürerken modal kapanıp açılırsa emoji kaybolmasın
    try {
      const st = sessionStorage.getItem('pgv:device-link');
      return st ? ((JSON.parse(st) as { eph_pub?: string }).eph_pub ?? null) : null;
    } catch {
      return null;
    }
  });
  const [linkSas, setLinkSas] = useState<string[] | null>(null);
  const [qrJoin, setQrJoin] = useState(false);
  const [qrCode, setQrCode] = useState('');
  const [qrStatus, setQrStatus] = useState<QrStatus | null>(null);
  const [qrInvite, setQrInvite] = useState<ReturnType<typeof parseQrInvitePayload> | null>(null);
  const [qrSas, setQrSas] = useState<string[] | null>(null);
  const [qrScanning, setQrScanning] = useState(false);
  const qrVideo = useRef<HTMLVideoElement>(null);
  const scanAbort = useRef<AbortController | null>(null);
  useEffect(() => () => { scanAbort.current?.abort(); }, []);

  // ortak SAS kaynağı: primary'de link isteğindeki pub, joinee'de kendi pub'ı
  const sasSource = pendingLink?.ephemeral_pub ?? ephPubB64;
  useEffect(() => {
    if (!sasSource) {
      setLinkSas(null);
      return;
    }
    let alive = true;
    void sasEmoji(sasSource, 4).then((e) => {
      if (alive) setLinkSas(e);
    });
    return () => {
      alive = false;
    };
  }, [sasSource]);

  // primary onay akışı: pendingLink göründüğünde otomatik onay butonu aç
  if (pendingLink && phase === 'idle') setPhase('approved');

  // joinee: başlat butonu
  const start = async (): Promise<void> => {
    setPhase('starting');
    onError('');
    try {
      // 1) yeni cihaz keypair + deviceId üret
      const id = generateIdentity();
      const sign = generateSignIdentity();
      const newDeviceId = window.crypto.getRandomValues(new Uint8Array(16));
      // joinee'in kimliğini client-side üretiyoruz; sunucuya yalnız
      // public key'leri + link_token yazacağız
      // ephemeral keypair linking için
      const eph = newDhEphemeral();
      const r = await fetch('/api/devices/link/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.user ? '' : ''}`, // cookie tabanlı
        },
        body: JSON.stringify({ name: 'new device', device_id: b64(newDeviceId), ephemeral_pub: b64(eph.publicKey) }),
        credentials: 'same-origin',
      });
      if (!r.ok) throw new Error(`link start: ${r.status}`);
      const j = (await r.json()) as { link_token: string };
      setLinkToken(j.link_token);
      setEphPubB64(b64(eph.publicKey));
      // joinee'in kendi public key'lerini geçici sakla (finish'te kullanılacak)
      sessionStorage.setItem(
        'pgv:device-link',
        JSON.stringify({
          link_token: j.link_token,
          x25519_pub: b64(id.publicKey),
          ed25519_pub: b64(sign.signPublicKey),
          x25519_priv: b64(id.privateKey),
          ed25519_priv: b64(sign.signPrivateKey),
          device_id: b64(newDeviceId),
          eph_priv: b64(eph.privateKey),
          eph_pub: b64(eph.publicKey),
          user_id: auth.user?.id,
        }),
      );
      setPhase('waiting');
    } catch (e) {
      onError(e instanceof Error ? e.message : 'link start failed');
      setPhase('idle');
    }
  };

  const prepareQrJoinState = (userId?: string): { didB64: string; ephPubB64: string } => {
    const id = generateIdentity();
    const sign = generateSignIdentity();
    const did = window.crypto.getRandomValues(new Uint8Array(16));
    const eph = newDhEphemeral();
    sessionStorage.setItem('pgv:qr-device-link', JSON.stringify({
      x25519_pub: b64(id.publicKey), x25519_priv: b64(id.privateKey),
      ed25519_pub: b64(sign.signPublicKey), ed25519_priv: b64(sign.signPrivateKey),
      device_id: b64(did), eph_pub: b64(eph.publicKey), eph_priv: b64(eph.privateKey),
      user_id: userId ?? '', nick: auth.user?.nick,
    }));
    return { didB64: b64(did), ephPubB64: b64(eph.publicKey) };
  };

  const startWaiting = async (invite: QrInvite): Promise<void> => {
    setQrInvite(invite);
    setQrJoin(true);
    setPhase('waiting');
    const status = await useDeviceStore.getState().pollQrStatus(invite.invite_token, invite.expires_at);
    setQrStatus(status);
    if (!status.envelope_nonce || !status.envelope_ciphertext || !status.envelope_aad || !status.claim_device_id || !status.joinee_ephemeral_pub) throw new Error('invalid QR approval');
    const tokenHash = await sha256Hex(invite.invite_token);
    const sas = deriveLinkSas(tokenHash, invite.primary_device_id, status.claim_device_id, status.joinee_ephemeral_pub, status.envelope_nonce, status.envelope_ciphertext, status.envelope_aad);
    setQrSas(sas);
    setPhase('sas');
  };

  const beginQrJoin = async (raw: string): Promise<void> => {
    try {
      const invite = parseQrInvitePayload(raw);
      const { didB64, ephPubB64 } = prepareQrJoinState(invite.user_id);
      await useDeviceStore.getState().claimQrInvite(invite.invite_token, didB64, ephPubB64);
      await startWaiting(invite);
    } catch (e) {
      onError(e instanceof Error ? e.message : t('settings.devices.qrExpired'));
      setPhase('idle');
    }
  };

  // kamera yolu: anahtarlar taranmadan ÖNCE stash'e yazılır — scanWithCamera
  // claim'i kendisi yapar, bulunan davetle ortak waiting/SAS akışına girilir
  const beginQrCamera = (): void => {
    scanAbort.current?.abort();
    scanAbort.current = new AbortController();
    setQrScanning(true);
  };

  useEffect(() => {
    if (!qrScanning || phase !== 'idle') return;
    const video = qrVideo.current;
    if (!video) return;
    void (async () => {
      try {
        const { didB64, ephPubB64 } = prepareQrJoinState();
        const found = await useDeviceStore.getState().scanWithCamera(video, didB64, ephPubB64, scanAbort.current?.signal);
        setQrScanning(false);
        await startWaiting(found);
      } catch (e) {
        setQrScanning(false);
        if ((e as Error).message !== 'camera scan cancelled') {
          onError(e instanceof Error ? e.message : t('settings.devices.qrScanFailed'));
        }
      }
    })();
  }, [qrScanning, phase]);

  const finishQrJoin = async (): Promise<void> => {
    try {
      const stored = JSON.parse(sessionStorage.getItem('pgv:qr-device-link') ?? 'null') as Record<string, string> | null;
      if (!stored || !qrInvite || !qrStatus?.envelope_nonce || !qrStatus.envelope_ciphertext || !qrStatus.envelope_aad) throw new Error('QR link state lost');
      const tokenHash = await sha256Hex(qrInvite.invite_token);
      const context: DeviceTransferContext = {
        userId: qrInvite.user_id, linkToken: tokenHash, primaryDeviceId: qrInvite.primary_device_id,
        deviceId: stored.device_id, joineeEphemeralPublicKey: unb64(stored.eph_pub),
        primaryX25519PublicKey: unb64(qrInvite.primary_x25519_public_key), blobVersion: 1,
      };
      const envelope = { version: 1 as const, primary_device_id: context.primaryDeviceId, device_id: context.deviceId, ephemeral_pub: stored.eph_pub, envelope_nonce: qrStatus.envelope_nonce, envelope_ciphertext: qrStatus.envelope_ciphertext, envelope_aad: qrStatus.envelope_aad };
      const secret = openDeviceTransfer(envelope, unb64(stored.eph_priv), context);
      const blob = sealLinkedIdentityBlob(secret, qrInvite.user_id, context.deviceId, unb64(stored.x25519_priv), unb64(stored.ed25519_priv));
      const authKey = deriveDeviceAuthKeypair(secret, qrInvite.user_id, context.deviceId);
      await finishLink({ qr_invite_token: qrInvite.invite_token, name: 'QR device', device_id: context.deviceId, x25519_public_key: stored.x25519_pub, ed25519_public_key: stored.ed25519_pub, identity_blob: blob, identity_blob_version: 1, device_auth_public_key: b64(authKey.publicKey) });
      await useAuthStore.getState().loginLinked(auth.user?.nick ?? stored.nick ?? '', qrInvite.user_id, unb64(context.deviceId), secret);
      sessionStorage.removeItem('pgv:qr-device-link');
      setPhase('completed');
      await loadBootstrap();
    } catch (e) { onError(e instanceof Error ? e.message : t('settings.devices.provisionFailed')); setPhase('idle'); }
  };

  // joinee: device:link_approved event'ini dinle
  useEffect(() => {
    if (phase !== 'waiting') return;
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ link_token: string; approval: string | Record<string, unknown> }>).detail;
      setApproved(detail);
      setPhase('approved');
    };
    window.addEventListener('pgv:device-link-approved', handler);
    return () => window.removeEventListener('pgv:device-link-approved', handler);
  }, [phase]);

  // joinee: approval geldi → finishLink
  useEffect(() => {
    if (phase !== 'approved' || !approved || pendingLink) return;
    void (async () => {
      try {
        const stored = sessionStorage.getItem('pgv:device-link');
        if (!stored) throw new Error('link state lost');
        const parsed = JSON.parse(stored) as {
          link_token: string;
          x25519_pub: string;
          x25519_priv: string;
          ed25519_pub: string;
          ed25519_priv: string;
          eph_pub: string;
          eph_priv: string;
          user_id?: string;
        };
        if (parsed.link_token !== approved.link_token) return;
        let finishBody: Record<string, unknown> = {
          link_token: approved.link_token,
          x25519_public_key: parsed.x25519_pub,
          ed25519_public_key: parsed.ed25519_pub,
        };
        if (typeof approved.approval === 'string') {
          const [sigB64, signPubB64] = approved.approval.split('.');
          if (!sigB64 || !signPubB64 || !sodium.crypto_sign_verify_detached(unb64(sigB64), new TextEncoder().encode(parsed.eph_pub), unb64(signPubB64))) throw new Error('invalid primary approval');
        } else {
          const envelope = approved.approval as Record<string, string | number>;
          const userId = parsed.user_id ?? auth.user?.id;
          if (!userId || envelope.version !== 1 || typeof envelope.envelope_aad !== 'string') throw new Error('invalid transfer approval');
          const aad = unb64(envelope.envelope_aad);
          const prefix = new TextEncoder().encode(userId + approved.link_token + envelope.primary_device_id + envelope.device_id);
          const primaryPub = aad.slice(prefix.length + 32, prefix.length + 64);
          const context: DeviceTransferContext = {
            userId,
            linkToken: approved.link_token,
            primaryDeviceId: String(envelope.primary_device_id),
            deviceId: String(envelope.device_id),
            joineeEphemeralPublicKey: unb64(parsed.eph_pub),
            primaryX25519PublicKey: primaryPub,
            blobVersion: 1,
          };
          const secret = openDeviceTransfer(envelope as never, unb64(parsed.eph_priv), context);
          const blob = sealLinkedIdentityBlob(secret, userId, context.deviceId, unb64(parsed.x25519_priv), unb64(parsed.ed25519_priv));
          const authKey = deriveDeviceAuthKeypair(secret, userId, context.deviceId);
          finishBody = {
            ...finishBody,
            device_id: context.deviceId,
            identity_blob: blob,
            identity_blob_version: 1,
            device_auth_public_key: b64(authKey.publicKey),
          };
          await finishLink(finishBody);
          await useAuthStore.getState().loginLinked(auth.user?.nick ?? '', userId, unb64(context.deviceId), secret);
          setCompleted(context.deviceId);
          setPhase('completed');
          await loadBootstrap();
          return;
        }
        const j = await finishLink(finishBody);
        setCompleted(j.device_id);
        setPhase('completed');
        await loadBootstrap();
      } catch (e) {
        onError(e instanceof Error ? e.message : 'finish failed');
        setPhase('idle');
      }
    })();
  }, [phase, approved, pendingLink, finishLink, loadBootstrap, onError]);

  // primary: pendingLink göründüğünde approval üret
  const approve = async (): Promise<void> => {
    if (!pendingLink) return;
    // primary kendi X25519 private + joinee ephemeral pub → shared secret;
    // Ed25519 imzasıyla approval üret. MVP: basit imza.
    // (Production: shared secret'i HKDF ile türet, imzaya nonce ekle.)
    try {
      const mySign = auth.signPrivateKey;
      if (!mySign) throw new Error('imza anahtarı yok');
      const { sodium } = await import('../crypto/sodium');
      await sodium;
      // primary'ın kendi public key'ini de ekleyelim ki joinee DH'yi türetebilsin
      const myPub = auth.publicKey;
      if (!myPub) throw new Error('public key yok');
      const requestedDeviceId = pendingLink.requested_device_id;
      let approval: string | Record<string, unknown>;
      if (requestedDeviceId && auth.privateKey && auth.user) {
        const primaryDeviceId = pendingLink.primary_device_id ?? `legacy_${auth.user.id}`;
        const context: DeviceTransferContext = {
          userId: auth.user.id,
          linkToken: pendingLink.device_id,
          primaryDeviceId,
          deviceId: requestedDeviceId,
          joineeEphemeralPublicKey: unb64(pendingLink.ephemeral_pub),
          primaryX25519PublicKey: myPub,
          blobVersion: 1,
        };
        const envelope = sealDeviceTransfer(generateDeviceSecret(), auth.privateKey, context);
        const transcript = [
          'postacim/device-link/v1', pendingLink.device_id, primaryDeviceId, requestedDeviceId,
          pendingLink.ephemeral_pub, envelope.envelope_nonce, envelope.envelope_ciphertext, envelope.envelope_aad,
        ].join('\x00');
        approval = { ...envelope, signature: b64(sodium.crypto_sign_detached(new TextEncoder().encode(transcript), mySign)) };
      } else {
        const sig = sodium.crypto_sign_detached(new TextEncoder().encode(pendingLink.ephemeral_pub), mySign);
        approval = b64(sig) + '.' + b64(myPub);
      }
      await approveLink(pendingLink.device_id, approval);
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : 'approve failed');
    }
  };

  if (pendingLink) {
    // primary onay modu
    return (
      <Modal title={t('settings.devices.linkRequestTitle')} onClose={onClose}>
        <div className="flex w-full min-w-0 flex-col gap-3 text-sm text-paper-200">
          <p>{t('settings.devices.linkRequestBody', { name: pendingLink.device_name })}</p>
          <p className="text-xs text-paper-400">{t('settings.devices.linkEmojiHint')}</p>
          {linkSas && (
            <div
              aria-hidden
              className="flex flex-wrap select-none justify-center gap-2 rounded border border-brass-700/40 bg-night-950 px-3 py-2 text-xl leading-none"
            >
              {linkSas.map((e, i) => (
                <span key={i}>{e}</span>
              ))}
            </div>
          )}
          <div className="rounded border border-night-700 bg-night-950 px-3 py-2 font-mono text-xs text-lamp-300">
            {shortFingerprint(unb64(pendingLink.ephemeral_pub))}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="btn-ghost flex-1">{t('settings.devices.linkDecline')}</button>
            <button
              onClick={() => void approve()}
              className="btn-lamp flex-1"
            >
              {t('settings.devices.linkApprove')}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  // joinee akışı
  if (phase === 'idle') {
    return (
      <Modal title={t('settings.devices.linkBtn')} onClose={onClose}>
        <div className="flex w-full min-w-0 flex-col gap-3 text-sm text-paper-200">
          <p className="text-xs text-paper-400">{t('settings.devices.linkIntro')}</p>
          <button onClick={() => void start()} className="btn-lamp">{t('settings.devices.linkBtn')}</button>
          <button onClick={() => setQrJoin(true)} className="btn-ghost">{t('settings.devices.qrScan')}</button>
          {qrJoin && <>
            {qrScanning ? (
              <>
                <video ref={qrVideo} className="aspect-video w-full rounded bg-black object-cover" playsInline muted />
                <p className="text-center text-xs text-paper-400">{t('settings.devices.qrScanning')}</p>
                <button className="btn-ghost" onClick={() => { scanAbort.current?.abort(); setQrScanning(false); }}>{t('settings.devices.qrCancel')}</button>
              </>
            ) : (
              <>
                <input className="input" value={qrCode} onChange={(e) => setQrCode(e.target.value)} placeholder={t('settings.devices.qrManual')} />
                <button className="btn-lamp" onClick={() => void beginQrJoin(qrCode)}>{t('settings.devices.qrManual')}</button>
                <button className="btn-ghost" onClick={beginQrCamera}>{t('settings.devices.qrScan')}</button>
              </>
            )}
          </>}
          <button onClick={onClose} className="btn-ghost">{t('settings.devices.linkDecline')}</button>
        </div>
      </Modal>
    );
  }
  if (phase === 'sas' && qrJoin) {
    return <Modal title={t('settings.devices.qrWaiting')} onClose={onClose}><div className="flex flex-col gap-4 text-center"><div className="text-4xl">{qrSas?.join(' ')}</div><button className="btn-lamp" onClick={() => void finishQrJoin()}>{t('settings.devices.qrLinked')}</button><button className="btn-ghost" onClick={() => { setQrSas(null); setQrStatus(null); setPhase('idle'); }}>{t('settings.devices.qrSasMismatch')}</button></div></Modal>;
  }
  if (phase === 'starting' || phase === 'waiting') {
    return (
      <Modal title={t('settings.devices.linkBtn')} onClose={onClose}>
        <div className="flex w-full min-w-0 flex-col gap-3 text-sm text-paper-200">
          <p>{t('settings.devices.linkInProgress')}…</p>
          {linkSas && (
            <>
              <div
                aria-hidden
                className="flex flex-wrap select-none justify-center gap-2 rounded border border-brass-700/40 bg-night-950 px-3 py-2 text-xl leading-none"
              >
                {linkSas.map((e, i) => (
                  <span key={i}>{e}</span>
                ))}
              </div>
              <p className="text-xs text-paper-400">{t('settings.devices.linkCompareHint')}</p>
            </>
          )}
        </div>
      </Modal>
    );
  }
  if (phase === 'completed') {
    return (
      <Modal title={t('settings.devices.linkApprovedTitle')} onClose={onClose}>
        <div className="flex w-full min-w-0 flex-col gap-3 text-sm text-paper-200">
          <p className="text-lamp-300">{t('settings.devices.linkApprovedBody', { name: 'new device' })}</p>
          <button onClick={onClose} className="btn-lamp">{t('common.ok')}</button>
        </div>
      </Modal>
    );
  }
  return null;
}

function RevokeConfirm({
  device,
  onConfirm,
  onCancel,
  busy,
}: {
  device: DeviceInfo;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}): React.ReactNode {
  const { t } = useT();
  return (
    <ConfirmDialog
      title={t('settings.devices.revokeTitle', { name: device.name })}
      message={t('settings.devices.revokeMsg')}
      confirmLabel={busy ? '…' : t('settings.devices.revokeConfirm')}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

// ---------- Bildirimler sekmesi ----------

// ---------- Ses anahtarları ----------

const SOUND_ROWS: { key: SoundKey; label: 'settings.sndPttStart' | 'settings.sndPttStop' | 'settings.sndStreamEnd' | 'settings.sndMessage' | 'settings.sndMention' | 'settings.sndCall' | 'settings.sndInvite' | 'settings.sndFriend' | 'settings.sndJoin' | 'settings.sndLeave' | 'settings.sndMute' | 'settings.sndUnmute' | 'settings.sndStreamOn' | 'settings.sndStreamOff' | 'settings.sndStream' | 'settings.sndCamOn' | 'settings.sndCamOff' | 'settings.sndDeafen' | 'settings.sndUndeafen' }[] = [
  { key: 'message', label: 'settings.sndMessage' },
  { key: 'mention', label: 'settings.sndMention' },
  { key: 'call', label: 'settings.sndCall' },
  { key: 'invite', label: 'settings.sndInvite' },
  { key: 'friend', label: 'settings.sndFriend' },
  { key: 'join', label: 'settings.sndJoin' },
  { key: 'leave', label: 'settings.sndLeave' },
  { key: 'mute', label: 'settings.sndMute' },
  { key: 'unmute', label: 'settings.sndUnmute' },
  { key: 'streamOn', label: 'settings.sndStreamOn' },
  { key: 'streamOff', label: 'settings.sndStreamOff' },
  { key: 'stream', label: 'settings.sndStream' },
  { key: 'streamEnd', label: 'settings.sndStreamEnd' },
  { key: 'pttStart', label: 'settings.sndPttStart' },
  { key: 'pttStop', label: 'settings.sndPttStop' },
  { key: 'camOn', label: 'settings.sndCamOn' },
  { key: 'camOff', label: 'settings.sndCamOff' },
  { key: 'deafen', label: 'settings.sndDeafen' },
  { key: 'undeafen', label: 'settings.sndUndeafen' },
];

/** Her olay için ayrı ses anahtarı + önizleme düğmesi. */
function SoundKeyList(): React.ReactNode {
  const { t } = useT();
  const volume = useSettingsStore((s) => s.soundVolume);
  const setVolume = useSettingsStore((s) => s.setSoundVolume);
  const soundKeys = useSettingsStore((s) => s.soundKeys);
  const toggleSoundKey = useSettingsStore((s) => s.toggleSoundKey);
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-night-700 bg-night-900/60 p-2.5">
      <div>
        <div className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('settings.sounds')}
        </div>
        <p className="text-xs text-paper-400">{t('settings.soundsHint')}</p>
      </div>
      <label className="flex flex-wrap items-center gap-2 rounded-lg bg-night-800 px-3 py-2 text-sm text-paper-100">
        {t('settings.soundVolume')}
        <input type="range" min={0} max={100} value={volume} className="h-8 min-w-20 flex-1 accent-lamp-500"
          aria-valuetext={`${volume}%`} onChange={e => setVolume(e.currentTarget.valueAsNumber)}
          onPointerUp={() => playSound('message', true)} />
        <span className="w-11 text-right text-xs tabular-nums" aria-hidden>{volume}%</span>
      </label>
      {SOUND_ROWS.map(({ key, label }) => (
        <div key={key} className="flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={soundKeys[key]}
            aria-label={t(label)}
            onClick={() => toggleSoundKey(key)}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm transition-colors hover:bg-night-800"
          >
            {soundKeys[key] ? (
              <Volume2 size={15} className="shrink-0 text-lamp-500" />
            ) : (
              <VolumeX size={15} className="shrink-0 text-paper-500" />
            )}
            <span className="flex-1 text-paper-100">{t(label)}</span>
            <span
              className={`rounded px-1.5 py-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em] ${
                soundKeys[key] ? 'bg-lamp-100 text-lamp-300' : 'bg-night-700 text-paper-500'
              }`}
            >
              {soundKeys[key] ? t('settings.on') : t('settings.off')}
            </span>
          </button>
          <button
            type="button"
            onClick={() => playSound(key, true)}
            className="ui-tool"
            title={t('settings.sndTest')}
            aria-label={`${t('settings.sndTest')} · ${t(label)}`}
          >
            <Play size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------- Ses ve Video sekmesi ----------

/** Cihaz seçimi + yayın kalitesi. Çağrı sırasındaki kontrol çubuğundaki
 *  menüyle aynı veriyi gösterir; buradan seçim kalıcıdır. */
function MediaTab(): React.ReactNode {
  const { t } = useT();
  const noiseFilter = useVoiceStore((s) => s.noiseFilter);
  const toggleNoiseFilter = useVoiceStore((s) => s.toggleNoiseFilter);
  const pushToTalk = useVoiceStore((s) => s.pushToTalk);
  const setPushToTalk = useVoiceStore((s) => s.setPushToTalk);
  return (
    <div className="flex flex-col gap-3">
      <DeviceSettingsBlock />
      <hr className="border-night-700" />
      <div className="flex flex-col gap-1">
        <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('call.noiseFilter')}
        </span>
        <span className="text-xs text-paper-500">{t('call.noiseFilterHint')}</span>
        <button
          type="button"
          onClick={() => void toggleNoiseFilter()}
          aria-pressed={noiseFilter}
          className={`btn-ghost mt-1 self-start !text-xs ${noiseFilter ? '!border-lamp-500/70 !text-lamp-300' : ''}`}
        >
          {noiseFilter ? t('call.noiseFilterOn') : t('call.noiseFilterOff')}
        </button>
      </div>
      <hr className="border-night-700" />
      <div className="flex flex-col gap-1">
        <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('call.pttLabel')}
        </span>
        <span className="text-xs text-paper-500">{t('call.pttHint')}</span>
        <div className="mt-1 flex items-center gap-2">
          <PttKeyCapture />
          <button
            type="button"
            onClick={() => setPushToTalk(!pushToTalk)}
            aria-pressed={pushToTalk}
            className={`btn-ghost !text-xs ${pushToTalk ? '!border-lamp-500/70 !text-lamp-300' : ''}`}
          >
            {pushToTalk ? t('settings.on') : t('settings.off')}
          </button>
        </div>
      </div>
      <hr className="border-night-700" />
      <div className="flex flex-col gap-1">
        <span className="font-display text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-500">
          {t('call.quality')}
        </span>
        <span className="text-xs text-paper-500">{t('call.qualityHint')}</span>
        <CallQualityPicker align="start" />
      </div>
    </div>
  );
}

/** PTT tuşu seçici — "tuşa bas…" düğmesi bir sonraki tuşu yakalar
 *  (KeyboardEvent.code; Esc iptal, salt değiştirici tuşlar yok sayılır). */
function PttKeyCapture(): React.ReactNode {
  const { t } = useT();
  const pttKey = useSettingsStore((s) => s.pttKey);
  const setPttKey = useSettingsStore((s) => s.setPttKey);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      setListening(false);
      if (e.code === 'Escape') return; // iptal
      // salt değiştirici tuşlar (Shift/Ctrl/Alt/Meta tek başına) yakalanmaz
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      setPttKey(e.code);
    };
    // capture: global PTT dinleyicisinden önce yakala — oda canlıysa tuş
    // mikrofonu değil seçiciyi tetiklesin
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening, setPttKey]);

  return (
    <button
      type="button"
      onClick={() => setListening((v) => !v)}
      aria-pressed={listening}
      className={`btn-ghost !font-mono !text-xs ${listening ? '!border-lamp-500/70 !text-lamp-300 animate-pulse' : ''}`}
      title={t('call.pttKeyLabel')}
    >
      <Keyboard size={12} />
      {listening ? t('call.pttPressKey') : pttKeyLabel(pttKey)}
    </button>
  );
}

function NotificationsTab(): React.ReactNode {
  const { t } = useT();
  const soundOn = useSettingsStore((s) => s.soundOn);
  const desktopOn = useSettingsStore((s) => s.desktopOn);
  const toggleSound = useSettingsStore((s) => s.toggleSound);
  const [error, setError] = useState<string | null>(null);

  const [requesting, setRequesting] = useState(false);
  const toggleDesktop = async (): Promise<void> => {
    if (requesting) return;
    setError(null);
    if (desktopOn) {
      useSettingsStore.getState().disableDesktop();
      return;
    }
    if (typeof Notification === 'undefined') {
      setError(t('settings.notifUnsupported'));
      return;
    }
    if (Notification.permission === 'denied') {
      setError(t('settings.notifDenied'));
      return;
    }
    setRequesting(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') useSettingsStore.getState().enableDesktop();
      else setError(t(perm === 'denied' ? 'settings.notifDenied' : 'settings.notifDeclined'));
    } catch {
      setError(t('settings.notifUnsupported'));
    } finally {
      setRequesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <button
        role="switch"
        aria-checked={soundOn}
        aria-label={t('settings.sound')}
        onClick={toggleSound}
        className="flex min-h-12 items-center gap-2.5 rounded-xl border border-night-700 px-3 py-2 text-left transition-colors hover:bg-night-800"
      >
        {soundOn ? <Bell size={16} className="text-lamp-500" /> : <BellOff size={16} className="text-paper-500" />}
        <span className="flex-1 text-sm text-paper-100">{t('settings.sound')}</span>
        <span
          className={`rounded px-1.5 py-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em] ${
            soundOn ? 'bg-lamp-100 text-lamp-300' : 'bg-night-700 text-paper-500'
          }`}
        >
          {soundOn ? t('settings.on') : t('settings.off')}
        </span>
      </button>
      <button
        role="switch"
        aria-checked={desktopOn}
        aria-label={t('settings.desktop')}
        disabled={requesting}
        aria-busy={requesting}
        onClick={() => void toggleDesktop()}
        className="flex min-h-12 items-center gap-2.5 rounded-xl border border-night-700 px-3 py-2 text-left transition-colors hover:bg-night-800"
      >
        <MonitorUp size={16} className={desktopOn ? 'text-lamp-500' : 'text-paper-500'} />
        <span className="flex-1 text-sm text-paper-100">
          {t('settings.desktop')}
          <span className="block text-xs text-paper-500">{t('settings.desktopHint')}</span>
        </span>
        <span
          className={`rounded px-1.5 py-0.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em] ${
            desktopOn ? 'bg-lamp-100 text-lamp-300' : 'bg-night-700 text-paper-500'
          }`}
        >
          {desktopOn ? t('settings.on') : t('settings.off')}
        </span>
      </button>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <p className="text-xs text-paper-400">{t('settings.perCommunityHint')}</p>
      {soundOn && <SoundKeyList />}
    </div>
  );
}

function LocaleRow({
  code,
  active,
  onPick,
}: {
  code: Locale;
  active: boolean;
  onPick: (l: Locale) => void;
}): React.ReactNode {
  return (
    <button
      type="button"
      onClick={() => onPick(code)}
      aria-pressed={active}
      className={`flex min-h-11 items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-left text-sm transition-colors ${
        active
          ? 'border-lamp-500/70 bg-lamp-100/40 text-paper-50'
          : 'border-night-700 text-paper-300 hover:border-brass-600 hover:bg-night-800'
      }`}
    >
      <span aria-hidden className="text-base leading-none">
        {LOCALE_FLAG[code]}
      </span>
      <span className="flex-1">{LOCALE_LABEL[code]}</span>
      {active && <Check size={14} className="text-lamp-300" aria-hidden />}
    </button>
  );
}
