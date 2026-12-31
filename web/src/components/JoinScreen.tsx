import { useEffect, useState } from 'react';
import { useJoinStore } from '../state/joinStore';
import type { ParsedInvite } from '../crypto/invite';
import { useT } from '../i18n/I18nProvider';
import PasswordInput from './PasswordInput';
import { PigeonMark } from './Brand';

export default function JoinScreen({ invite }: { invite: ParsedInvite }) {
  const { t } = useT();
  const status = useJoinStore((s) => s.status);
  const error = useJoinStore((s) => s.error);
  const communityName = useJoinStore((s) => s.communityName);
  const start = useJoinStore((s) => s.start);
  const complete = useJoinStore((s) => s.complete);
  const submitPassword = useJoinStore((s) => s.submitPassword);
  const [password, setPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    void start(invite.code, invite.ephPriv, invite.signPub);
  }, [invite, start]);

  useEffect(() => {
    if (status === 'joined') {
      location.hash = '';
      useJoinStore.getState().reset();
    }
  }, [status]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-night-950 px-4 py-6 text-paper-100">
      <div className="w-full max-w-96 rounded-3xl border border-night-600 bg-night-900 p-4 text-center [overflow-wrap:anywhere] sm:p-6 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)]">
        <div className="mb-5 flex items-center justify-center gap-2.5 border-b border-night-700 pb-4">
          <PigeonMark size={22} className="text-lamp-500" />
          <span className="plate !text-sm !tracking-[0.2em] text-paper-100">{t('join.title')}</span>
        </div>
        {status === 'loading' && <p role="status" className="mt-4 text-sm text-paper-300">{t('join.loading')}</p>}
        {status === 'idle' && error && (
          <p role="alert" className="mt-4 rounded-md border border-stamp-500/60 bg-stamp-100 px-3 py-2 text-sm text-stamp-400">{error}</p>
        )}
        {(status === 'ready' || status === 'joining') && (
          <div className="mt-4 flex flex-col gap-4">
            <p className="text-sm">
              {t('join.joiningCommunity', { name: communityName ?? '' })}
            </p>
            <p className="text-xs text-paper-500">
              {t('join.joinHint')}
            </p>
            {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
            <button onClick={() => void complete()} disabled={status === 'joining'} className="btn-lamp min-h-11 w-full">
              {status === 'joining' ? t('join.joining') : t('join.joinBtn')}
            </button>
          </div>
        )}
        {status === 'needs_password' && (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (pwBusy || !password) return;
              setPwBusy(true);
              void submitPassword(password).finally(() => setPwBusy(false));
            }}
          >
            <p className="text-sm">
              {t('join.needsPassword', { name: communityName ?? '' })}
            </p>
            <PasswordInput
              autoFocus
              value={password}
              onChange={setPassword}
              placeholder={t('join.pwPlaceholder')}
              ariaLabel={t('join.pwPlaceholder')}
              autoComplete="current-password"
              minLength={1}
              showStrength={false}
            />
            {error && <p role="alert" className="text-sm text-stamp-400">{error}</p>}
            <button
              type="submit"
              disabled={pwBusy || !password}
              className="btn-lamp min-h-11 w-full"
            >
              {pwBusy ? t('join.validating') : t('join.continueBtn')}
            </button>
          </form>
        )}
        {status !== 'joined' && (
          <button
            className="btn-ghost mt-3 min-h-11 w-full"
            disabled={pwBusy || status === 'joining' || status === 'loading'}
            onClick={() => {
              useJoinStore.getState().reset();
              location.hash = '';
            }}
          >
            {t('confirm.cancel')}
          </button>
        )}
      </div>
    </div>
  );
}
