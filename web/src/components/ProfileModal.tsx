import { ProfileDetails } from './ProfileDetails';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { useAuthStore } from '../state/authStore';
import { processAvatarFile, invalidateAvatar } from '../lib/avatar';
import { deviceUnlockSupported, hasDeviceUnlock } from '../crypto/devicekey';
import { useSecurityStore } from '../state/securityStore';
import Avatar from './Avatar';
import Modal from './Modal';
import { deriveKeys } from '../crypto/argon2';
import { b64 } from '../crypto/bytes';
import { serverMsg } from '../lib/serverMsg';
import { SponsorNote } from './SponsorNote';
import { useT } from '../i18n/I18nProvider';

export function DeleteAccountDialog({ nick, onCancel, onDeleted }: {
  nick: string;
  onCancel: () => void;
  onDeleted: () => Promise<void>;
}) {
  const { t } = useT();
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [needsPin, setNeedsPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canSubmit = !busy && password.length > 0 && (!needsPin || /^\d{6,8}$/.test(pin));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const { kdf_salt } = await api<{ kdf_salt: string }>(`/auth/kdf-params?nick=${encodeURIComponent(nick)}`);
      const { authMaterial } = await deriveKeys(password, kdf_salt);
      await api('/users/me', {
        method: 'DELETE',
        body: { auth_material: b64(authMaterial), ...(needsPin ? { pin } : {}) },
      });
      await onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.message.includes('kimlik bilgisi')) {
        setError(serverMsg('şifre doğrulanamadı'));
        setPassword('');
        setPin('');
      } else if (err instanceof ApiError && err.status === 403 && err.message === 'PIN gerekli') {
        setNeedsPin(true);
        if (pin) setError(t('settings.security.accountLockWrong'));
        setPin('');
      } else {
        setError(err instanceof Error ? err.message : t('common.failed'));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('profile.deleteTitle')} onClose={() => { if (!busy) onCancel(); }}>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-paper-300">{t('profile.deleteMessage')}</p>
        <label className="block text-sm">
          {t('settings.security.accountLockPassword')}
          <input className="input mt-1 w-full" type="password" autoComplete="current-password"
            required autoFocus disabled={busy} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {needsPin && (
          <label className="block text-sm">
            {t('settings.security.accountLockDeletePrompt')}
            <input className="input mt-1 w-full" type="password" inputMode="numeric" autoComplete="off"
              required autoFocus disabled={busy} minLength={6} maxLength={8} value={pin} onChange={(e) => setPin(e.target.value)} />
          </label>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>{t('confirm.cancel')}</button>
          <button type="submit" className="btn-stamp" disabled={!canSubmit}>{t('profile.deleteConfirm')}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function ProfileModal({ onClose }: { onClose: () => void }): React.ReactNode {
  const { t } = useT();
  const user = useAuthStore((s) => s.user);
  // anahtar defteri damgası — head'in kısa parmak izi (bant dışı karşılaştırma için)
  const keylogStamp = useSecurityStore((s) => s.keylogStamp);
  const setAvatar = useAuthStore((s) => s.setAvatar);
  const clearAvatar = useAuthStore((s) => s.clearAvatar);
  const logout = useAuthStore((s) => s.logout);
  const enrollDeviceUnlock = useAuthStore((s) => s.enrollDeviceUnlock);
  const removeDeviceUnlock = useAuthStore((s) => s.removeDeviceUnlock);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewBytes, setPreviewBytes] = useState<number>(0);
  const [hasAvatar, setHasAvatar] = useState<boolean>(user?.avatar_updated_at != null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // cihaz kilidi: destek yoksa bölüm hiç render edilmez
  const [deviceSupported, setDeviceSupported] = useState(false);
  const [deviceActive, setDeviceActive] = useState<boolean | null>(null);
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!(await deviceUnlockSupported())) return;
      if (!alive) return;
      setDeviceSupported(true);
      setDeviceActive(await hasDeviceUnlock());
    })();
    return () => {
      alive = false;
    };
  }, []);

  const onDeviceToggle = async (): Promise<void> => {
    setDeviceBusy(true);
    setDeviceError(null);
    try {
      if (deviceActive) await removeDeviceUnlock();
      else await enrollDeviceUnlock();
      setDeviceActive(!deviceActive);
    } catch (err) {
      setDeviceError(err instanceof Error ? err.message : t('common.failed'));
    } finally {
      setDeviceBusy(false);
    }
  };

  if (!user) return null;

  const onPick = (): void => fileRef.current?.click();

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const processed = await processAvatarFile(file);
      setPreview(processed.dataUrl);
      setPreviewBytes(processed.bytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'işlenemedi');
    } finally {
      setBusy(false);
    }
  };

  const onPaste = async (e: React.ClipboardEvent<HTMLDivElement>): Promise<void> => {
    const item = Array.from(e.clipboardData.items).find((i) => i.type.startsWith('image/'));
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const processed = await processAvatarFile(file);
      setPreview(processed.dataUrl);
      setPreviewBytes(processed.bytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'işlenemedi');
    } finally {
      setBusy(false);
    }
  };

  const onSave = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await setAvatar(preview);
      invalidateAvatar(user.id);
      setHasAvatar(true);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'kaydedilemedi');
    } finally {
      setBusy(false);
    }
  };

  const onClear = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await clearAvatar();
      invalidateAvatar(user.id);
      setHasAvatar(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'silinemedi');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('profile.title')} onClose={onClose}>
      <div className="flex w-full min-w-0 flex-col gap-3 [overflow-wrap:anywhere]" onPaste={onPaste}>
        <div className="flex items-center gap-3">
          {preview ? (
            <img
              src={preview}
              alt=""
              width={64}
              height={64}
              className="shrink-0 rounded-[30%] border border-night-600 object-cover"
            />
          ) : (
            <Avatar
              key={`${user.avatar_updated_at ?? 0}-${hasAvatar ? 'set' : 'empty'}`}
              userId={user.id}
              label={user.nick}
              size={64}
              srcOverride={hasAvatar ? undefined : null}
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold text-paper-50">
              {user.nick}
            </p>
            <p className="text-xs text-paper-400">
              {preview
                ? t('profile.avatarSize', { kb: (previewBytes / 1024).toFixed(1) })
                : hasAvatar
                  ? t('profile.avatarLoaded')
                  : t('profile.noAvatar')}
            </p>
          </div>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          onChange={(e) => void onFile(e)}
          className="hidden"
        />

        <div className="flex flex-wrap gap-2">
          <button onClick={onPick} disabled={busy} className="btn-ghost min-h-10 flex-1">
            {t('profile.pickFile')}
          </button>
          {preview && (
            <button type="button" className="btn-ghost min-h-10 flex-1" disabled={busy} onClick={() => { setPreview(null); setError(null); }}>
              {t('confirm.cancel')}
            </button>
          )}
          {preview && (
            <button onClick={() => void onSave()} disabled={busy} className="btn-lamp min-h-11 w-full">
              {busy ? t('profile.saving') : t('profile.save')}
            </button>
          )}
          {hasAvatar && !preview && (
            <button onClick={() => void onClear()} disabled={busy} className="btn-ghost min-h-10 flex-1 hover:!border-stamp-500/70 hover:!text-stamp-400">
              {t('profile.removeAvatar')}
            </button>
          )}
        </div>

        <p className="text-xs text-paper-400">
          {t('profile.pasteHint')}
        </p>

        <ProfileDetails key={user.id} id={user.id} edit />
        {keylogStamp && (
          <div className="rounded-xl border border-night-600 bg-night-950/70 px-3 py-2">
            <p className="font-display text-[10px] font-semibold uppercase tracking-[0.16em] text-paper-500">
              {t('profile.keylogStamp')}
            </p>
            <p className="select-all font-mono text-sm font-semibold tracking-[0.08em] text-lamp-300">
              {keylogStamp}
            </p>
            <p className="mt-0.5 text-xs text-paper-400">
              {t('profile.keylogHint')}
            </p>
          </div>
        )}

        {deviceSupported && deviceActive !== null && (
          <div className="mt-2 border-t border-night-700 pt-3">
            <button
              type="button"
              onClick={() => void onDeviceToggle()}
              disabled={deviceBusy}
              className={
                deviceActive
                  ? 'w-full min-h-11 rounded-xl border border-stamp-500/60 px-3 py-1.5 text-xs text-red-300 transition-colors hover:bg-stamp-100'
                  : 'w-full min-h-11 rounded-xl border border-lamp-600/50 bg-lamp-100/60 px-3 py-1.5 text-xs text-lamp-300 transition-colors hover:bg-lamp-100'
              }
            >
              {deviceBusy ? t('profile.deviceBusy') : deviceActive ? t('profile.deviceRemove') : t('profile.deviceEnroll')}
            </button>
            <p className="mt-1 text-xs text-paper-400">
              {deviceActive
                ? t('profile.deviceRemoveHint')
                : t('profile.deviceEnrollHint')}
            </p>
            {deviceError && <p role="alert" className="mt-1 text-xs text-red-300">{deviceError}</p>}
          </div>
        )}
        <button
          type="button"
          onClick={() => setConfirmDelete(true)}
          disabled={busy}
          className="mt-2 w-full min-h-11 rounded-xl border border-stamp-500/60 px-3 py-1.5 text-xs text-red-300 transition-colors hover:bg-stamp-100"
        >
          {t('profile.deleteAccount')}
        </button>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {confirmDelete && (
          <DeleteAccountDialog
            nick={user.nick}
            onCancel={() => setConfirmDelete(false)}
            onDeleted={async () => {
              await logout();
              onClose();
            }}
          />
        )}
        <div className="mt-2 border-t border-night-700 pt-3">
          <SponsorNote />
        </div>
      </div>
    </Modal>
  );
}
