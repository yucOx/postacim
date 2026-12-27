import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { useAppStore } from '../state/appStore';
import { wrapKeyFor } from '../crypto/identity';
import { processAvatarFile } from '../lib/avatar';
import { onServerEvent } from '../ws/socket';
import CommunityAvatar from './CommunityAvatar';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { Ban, Image, Link, Lock, UserPlus } from 'lucide-react';
import { toast } from './Toast';
import { useT } from '../i18n/I18nProvider';

interface BanRow {
  user_id: string;
  nick: string;
  created_at: number;
}
interface JoinRequestRow {
  user_id: string;
  nick: string;
  public_key: string;
  created_at: number;
}
interface InviteRow {
  id: string;
  code: string;
  target_nick: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: number | null;
}

const storedLinks = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem('pgv_invite_links') ?? '{}') ?? {};
  } catch {
    return {};
  }
};

// Genel bakış: ad + profil fotoğrafı. Ad ve fotoğraf düz sunucu metadata'sı
// (kanal adları gibi) — E2EE'ye dokunmaz. Düzenleme yalnız staff'ta açık;
// herkes görüntüler.
function OverviewTab({ communityId }: { communityId: string }) {
  const { t } = useT();
  const community = useAppStore((s) => s.communities.find((c) => c.id === communityId));
  const renameCommunity = useAppStore((s) => s.renameCommunity);
  const setCommunityAvatar = useAppStore((s) => s.setCommunityAvatar);
  const isStaff = community?.role === 'owner' || community?.role === 'admin';
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? community?.name ?? '';
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const processed = await processAvatarFile(file);
      setPreview(processed.dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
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
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const saveAvatar = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      await setCommunityAvatar(communityId, preview);
      setPreview(null);
      setMsg(t('community.avatarSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const clearAvatar = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await setCommunityAvatar(communityId, null);
      setMsg(t('community.avatarRemoved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (): Promise<void> => {
    const trimmed = name.trim();
    if (busy || !trimmed || trimmed === community?.name) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await renameCommunity(communityId, trimmed);
      setDraft(null);
      setMsg(t('community.renamed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  if (!community) return null;
  return (
    <div className="flex flex-col gap-3" onPaste={isStaff ? onPaste : undefined}>
      <div className="flex items-center gap-3 rounded-xl bg-night-800 p-3">
        {preview ? (
          <img src={preview} alt="" width={56} height={56} className="shrink-0 rounded-md object-cover" />
        ) : (
          <CommunityAvatar communityId={communityId} name={community.name} version={community.avatar_updated_at} size={56} />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-base font-semibold uppercase tracking-[0.08em] text-paper-50">
            {community.name}
          </p>
          <p className="text-[11px] text-paper-500">{t('community.overviewHint')}</p>
        </div>
      </div>
      {isStaff && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={(e) => void onFile(e)}
            className="hidden"
          />
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={name}
              disabled={busy}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void rename();
              }}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={64}
              className="input min-w-0 flex-1"
              aria-label={t('community.nameLabel')}
            />
            <button
              onClick={() => void rename()}
              disabled={busy || !name.trim() || name.trim() === community.name}
              className="btn-lamp"
            >
              {t('community.rename')}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => fileRef.current?.click()} disabled={busy} className="btn-ghost">
              {t('community.avatarPick')}
            </button>
            {preview && (
              <button onClick={() => void saveAvatar()} disabled={busy} className="btn-lamp">
                {t('community.avatarSave')}
              </button>
            )}
            {preview && <button className="btn-ghost" disabled={busy} onClick={() => setPreview(null)}>{t('confirm.cancel')}</button>}
            {!!community.avatar_updated_at && !preview && (
              <button
                onClick={() => void clearAvatar()}
                disabled={busy}
                className="btn-ghost hover:!border-stamp-500/70 hover:!text-stamp-400"
              >
                {t('community.avatarRemove')}
              </button>
            )}
          </div>
          <p className="text-[11px] text-paper-500">{t('community.pasteHint')}</p>
        </>
      )}
      {msg && <p role="status" className="text-sm text-verify-400">{msg}</p>}
      {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
    </div>
  );
}

function InvitesTab({ communityId }: { communityId: string }) {
  const { t } = useT();
  const createInvite = useAppStore((s) => s.createInvite);
  const [invites, setInvites] = useState<InviteRow[] | null>(null);
  const [mode, setMode] = useState<'open' | 'targeted'>('open');
  const [targetNick, setTargetNick] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [ttlHours, setTtlHours] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [freshLink, setFreshLink] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    const res = await api<{ invites: InviteRow[] }>(`/communities/${communityId}/invites`);
    setInvites(res.invites);
  };
  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }, [communityId]);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const link = await createInvite(communityId, {
        targetNick: mode === 'targeted' ? targetNick.trim() : undefined,
        maxUses: maxUses.trim() ? Number(maxUses) : undefined,
        ttlHours: ttlHours.trim() ? Number(ttlHours.replace(',', '.')) : undefined,
      });
      setFreshLink(link);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (inviteId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api(`/communities/${communityId}/invites/${inviteId}`, { method: 'DELETE' });
      setInvites((rows) => rows?.filter((item) => item.id !== inviteId) ?? null);
      if (freshLink === storedLinks()[inviteId]) setFreshLink(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t('message.copied'));
    } catch {
      setFreshLink(link);
      toast.error(t('common.failed'));
    }
  };
  const links = storedLinks();

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <form className="grid min-w-0 grid-cols-1 gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (!busy && (mode === 'open' || targetNick.trim())) void submit();
      }}>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-night-950 p-1">
          {(['open', 'targeted'] as const).map((value) => (
            <button type="button" key={value} aria-pressed={mode === value} disabled={busy}
              onClick={() => { setMode(value); setError(null); setFreshLink(null); }}
              className="min-h-10 rounded-lg px-2 text-sm text-paper-300 hover:bg-night-700 aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300">
              {t(value === 'open' ? 'community.openInvite' : 'community.targetedInvite')}
            </button>
          ))}
        </div>
        {mode === 'targeted' && (
          <input required value={targetNick} onChange={(e) => setTargetNick(e.target.value)}
            aria-label={t('community.targetPlaceholder')} placeholder={t('community.targetPlaceholder')} maxLength={24} className="input" />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-xs text-paper-300">
            {t('community.maxUsesPlaceholder')}
            <input type="number" min={1} step={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)}
              inputMode="numeric" placeholder="∞" className="input min-w-0" />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-paper-300">
            {t('community.ttlPlaceholder')}
            <input type="text" inputMode="decimal" pattern="(0*[1-9][0-9]*([.,][0-9]+)?|0*[.,][0-9]*[1-9][0-9]*)"
              value={ttlHours} onChange={(e) => setTtlHours(e.target.value)} placeholder="∞" className="input min-w-0" />
          </label>
        </div>
        <button type="submit" disabled={busy || (mode === 'targeted' && !targetNick.trim())} className="btn-lamp">
          {busy ? t('community.generating') : t('community.generate')}
        </button>
      </form>
      {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
      {freshLink && (
        <div className="rounded-md border border-lamp-600/50 bg-lamp-100/60 p-2">
          <p className="mb-1 text-[11px] text-lamp-300">{t('community.freshLinkHint')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input readOnly aria-label={t('community.freshLinkHint')} value={freshLink} className="input min-w-0 flex-1 truncate !py-1 !text-xs" onFocus={(e) => e.target.select()} />
            <button
              onClick={() => void copy(freshLink)}
              className="btn-ghost !px-2 !py-1 !text-xs"
            >
              {t('community.copy')}
            </button>
          </div>
        </div>
      )}
      <div className="mt-1">
        <h3 className="plate mb-1">{t('community.existingInvites')}</h3>
        {invites === null && !error && <p role="status" className="text-sm text-paper-500">{t('community.loading')}</p>}
        {invites?.length === 0 && <p className="text-sm text-paper-500">{t('community.noInvites')}</p>}
        {invites?.map((inv) => {
          const link = links[inv.id];
          return (
            <div key={inv.id} className="flex flex-wrap items-center gap-2 border-b border-night-700 py-3 text-sm">
              <span className="w-full truncate font-mono text-xs text-paper-100">{inv.code}</span>
              <span className="min-w-0 flex-[1_1_10rem] break-words text-xs text-paper-300">
                {inv.target_nick ? `→ ${inv.target_nick}` : t('community.inviteOpen')} · {inv.uses}/{inv.max_uses ?? '∞'}
                {inv.expires_at ? ` · ${new Date(inv.expires_at).toLocaleString()}` : ''}
              </span>
              {link ? (
                <button onClick={() => void copy(link)} className="btn-ghost text-xs">
                  {t('community.inviteCopy')}
                </button>
              ) : (
                <span className="text-[10px] text-paper-500">{t('community.inviteNotInBrowser')}</span>
              )}
              <button disabled={busy} onClick={() => void revoke(inv.id)} className="btn-ghost text-xs text-stamp-400">{t('community.revoke')}</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RequestsTab({ communityId }: { communityId: string }) {
  const { t } = useT();
  const [requests, setRequests] = useState<JoinRequestRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    const res = await api<{ requests: JoinRequestRow[] }>(`/communities/${communityId}/join-requests`);
    setRequests(res.requests);
    setError(null);
  };
  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
    return onServerEvent((e) => {
      if (e.type === 'join_request:new' && e.community_id === communityId) void load().catch(() => setError(t('common.error')));
      if (e.type === 'community:member_added' && e.community_id === communityId) void load().catch(() => setError(t('common.error')));
    });
  }, [communityId]);

  const approve = async (r: JoinRequestRow): Promise<void> => {
    setBusyId(r.user_id);
    setError(null);
    try {
      const com = useAppStore.getState().communities.find((c) => c.id === communityId);
      if (!com) throw new Error(t('community.communityNotFound'));
      const verifiedKey = await useAppStore.getState().verifiedKeyFor(r.user_id, r.public_key);
      if (!verifiedKey) throw new Error('üye anahtarı doğrulanamadı');
      const wrappedKeys = [];
      for (const ch of com.channels) {
        const key = await useAppStore.getState().ensureChannelKey(ch.id);
        wrappedKeys.push({ channel_id: ch.id, key_version: ch.key_version, wrapped_key: wrapKeyFor(key, verifiedKey) });
      }
      await api(`/communities/${communityId}/join-requests/${r.user_id}/approve`, {
        method: 'POST',
        body: { wrapped_keys: wrappedKeys },
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('community.requestError'));
    } finally {
      setBusyId(null);
    }
  };

  const deny = async (r: JoinRequestRow): Promise<void> => {
    setBusyId(r.user_id);
    setError(null);
    try {
      await api(`/communities/${communityId}/join-requests/${r.user_id}/deny`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('community.requestError'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      {requests === null && !error && <p role="status" className="text-sm text-paper-500">{t('community.loading')}</p>}
      {requests?.length === 0 && <p className="text-sm text-paper-500">{t('community.noRequests')}</p>}
      {error && <p role="alert" className="mb-2 text-sm text-stamp-400">{error}</p>}
      {requests?.map((r) => (
        <div key={r.user_id} className="flex flex-wrap items-center gap-2 border-b border-night-700 py-2">
          <span className="min-w-0 flex-[1_1_8rem] break-words text-sm text-paper-100">{r.nick}</span>
          <button
            onClick={() => void approve(r)}
            disabled={busyId !== null}
            className="btn-ghost !text-xs"
          >
            {t('community.approve')}
          </button>
          <button
            onClick={() => void deny(r)}
            disabled={busyId !== null}
            className="btn-ghost !px-1.5 !py-0.5 !text-[11px]"
          >
            {t('community.deny')}
          </button>
        </div>
      ))}
      <p className="mt-2 text-[11px] text-paper-500">{t('community.approveHint')}</p>
    </div>
  );
}

function PasswordTab({ communityId }: { communityId: string }) {
  const { t } = useT();
  const setJoinPassword = useAppStore((s) => s.setJoinPassword);
  const removeJoinPassword = useAppStore((s) => s.removeJoinPassword);
  const hasPassword = useAppStore(
    (s) => s.communities.find((c) => c.id === communityId)?.has_join_password ?? false,
  );
  const [removing, setRemoving] = useState(false);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    if (pw !== pw2) {
      setError(t('community.mismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await setJoinPassword(communityId, pw);
      setMsg(hasPassword ? t('community.passwordUpdated') : t('community.passwordSet'));
      setPw('');
      setPw2('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-paper-500">
        {hasPassword
          ? t('community.passwordActive')
          : t('community.passwordInactive')}
      </p>
      {/* form: parola alanında Enter göndersin */}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && pw.length >= 4) void submit();
        }}
      >
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required aria-label={t('community.passwordPlaceholder')} placeholder={t('community.passwordPlaceholder')} minLength={4}
          className="input" />
        <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required aria-label={t('community.passwordAgain')} placeholder={t('community.passwordAgain')} minLength={4}
          className="input" />
        {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
        {msg && <p role="status" className="text-sm text-verify-400">{msg}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy || pw.length < 4 || !pw2}
            className="btn-lamp flex-1">
            {busy ? t('nav.creating') : hasPassword ? t('community.passwordChange') : t('community.passwordSetup')}
          </button>
          {hasPassword && (
            <button type="button" disabled={busy} onClick={() => setRemoving(true)}
              className="btn-ghost">
              {t('community.passwordRemove')}
            </button>
          )}
        </div>
      </form>
      {removing && (
        <ConfirmDialog title={t('members.confirmTitle')} message={`${t('community.tabPassword')} · ${t('community.passwordRemove')}`}
          danger confirmLabel={t('community.passwordRemove')} onCancel={() => setRemoving(false)}
          onConfirm={() => {
            setRemoving(false);
            setBusy(true);
            setError(null);
            setMsg(null);
            void removeJoinPassword(communityId)
              .then(() => { setPw(''); setPw2(''); setMsg(t('community.passwordRemoved')); })
              .catch((err) => setError(err instanceof Error ? err.message : t('common.error')))
              .finally(() => setBusy(false));
          }} />
      )}
      <p className="text-xs text-paper-500">
        {t('community.passwordRotatedHint')}
      </p>
    </div>
  );
}

export default function CommunitySettings({ communityId, onClose }: { communityId: string; onClose: () => void }) {
  const { t } = useT();
  const myRole = useAppStore((s) => s.communities.find((c) => c.id === communityId)?.role);
  const pendingCount = useAppStore((s) => s.communities.find((c) => c.id === communityId)?.pending_join_requests ?? 0);
  const isOwner = myRole === 'owner';
  const [tab, setTab] = useState<'overview' | 'requests' | 'invites' | 'bans' | 'password'>('overview');
  const [banError, setBanError] = useState<string | null>(null);
  const [unbanning, setUnbanning] = useState(false);
  const [bans, setBans] = useState<BanRow[] | null>(null);

  useEffect(() => {
    if (tab === 'bans' && bans === null) {
      setBanError(null);
      void api<{ bans: BanRow[] }>(`/communities/${communityId}/bans`)
        .then((res) => setBans(res.bans))
        .catch((err) => setBanError(err instanceof Error ? err.message : t('common.error')));
    }
  }, [tab, bans, communityId]);

  const unban = async (userId: string): Promise<void> => {
    setBanError(null);
    setUnbanning(true);
    try {
      await api(`/communities/${communityId}/bans/${userId}`, { method: 'DELETE' });
      setBans((prev) => prev?.filter((b) => b.user_id !== userId) ?? null);
    } catch (err) {
      setBanError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setUnbanning(false);
    }
  };

  return (
    <Modal title={t('community.title')} onClose={onClose} wide>
      <div className="flex flex-col gap-4 md:min-h-[min(400px,60dvh)] md:flex-row">
        <div className="grid grid-cols-2 content-start gap-1 border-b border-night-700 pb-3 sm:grid-cols-3 md:w-44 md:shrink-0 md:grid-cols-1 md:border-r md:border-b-0 md:pr-3">
          {(['overview', 'requests', 'invites', 'bans', ...(isOwner ? (['password'] as const) : [])] as const).map((tabKey) => (
            <button key={tabKey} onClick={() => setTab(tabKey)} aria-pressed={tab === tabKey}
              className="flex min-h-10 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs text-paper-300 [overflow-wrap:anywhere] hover:bg-night-700 aria-pressed:bg-lamp-100 aria-pressed:text-lamp-300 md:text-sm [&>svg]:shrink-0">
              {{ overview: <Image size={15} />, requests: <UserPlus size={15} />, invites: <Link size={15} />, bans: <Ban size={15} />, password: <Lock size={15} /> }[tabKey]}
              {tabKey === 'requests'
                ? pendingCount
                  ? t('community.requestsCount', { n: pendingCount })
                  : t('community.tabRequests')
                : tabKey === 'invites'
                  ? t('community.tabInvites')
                  : tabKey === 'bans'
                    ? t('community.tabBans')
                    : tabKey === 'password'
                      ? t('community.tabPassword')
                      : t('community.tabOverview')}
            </button>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          {tab === 'overview' && <OverviewTab communityId={communityId} />}
          {tab === 'requests' && <RequestsTab communityId={communityId} />}
          {tab === 'invites' && <InvitesTab communityId={communityId} />}
          {tab === 'password' && isOwner && <PasswordTab communityId={communityId} />}
          {tab === 'bans' && (
            <div>
              {banError && <p role="alert" className="text-sm text-stamp-400">{banError}</p>}
              {bans === null && !banError && <p className="text-sm text-paper-500">{t('community.loading')}</p>}
              {bans?.length === 0 && <p className="text-sm text-paper-500">{t('community.noBans')}</p>}
              {bans?.map((b) => (
                <div key={b.user_id} className="flex flex-wrap items-center gap-2 border-b border-night-700 py-2">
                  <span className="min-w-0 flex-[1_1_8rem] break-words text-sm text-paper-100">{b.nick}</span>
                  <button disabled={unbanning} onClick={() => void unban(b.user_id)} className="btn-ghost !px-1.5 !py-0.5 !text-[11px]">
                    {t('community.unban')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
