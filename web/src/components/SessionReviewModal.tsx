import { useState } from 'react';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { useT } from '../i18n/I18nProvider';
import { api } from '../api/client';
import { revokeReviewSession, type ReviewSession } from './sessionReview';

export default function SessionReviewModal({ nick, sessions: initial, first, onClose, onManage }: { nick: string; sessions: ReviewSession[]; first: boolean; onClose: () => void; onManage: () => void }): React.ReactNode {
  const { t } = useT();
  const [sessions, setSessions] = useState(initial);
  const [pending, setPending] = useState<ReviewSession | null>(null);
  const revoke = (session: ReviewSession): void => { void revokeReviewSession(session, (path) => api(path, { method: 'DELETE' }), (id) => setSessions((list) => list.filter((item) => item.id !== id))); };
  return <Modal title={t('shell.sessionReview0', { nick })} onClose={onClose}>
    <div className="space-y-3">
      <p className="text-sm text-paper-300">{t('shell.sessionReview1', { n: sessions.length })}</p>
      {first && <p className="text-xs text-lamp-300">{t('shell.sessionReview3')}</p>}
      <div className="space-y-1">{sessions.map((session) => <div key={session.id} className={`flex items-center gap-2 rounded-lg p-2 ${session.current ? 'border border-lamp-500/50 bg-lamp-100/20' : 'bg-night-800'}`}><div className="min-w-0 flex-1"><div className={`truncate text-sm ${session.current ? 'font-semibold text-lamp-300' : 'text-paper-200'}`}>{session.current ? t('shell.sessionReview2') : session.label}</div>{!session.current && <div className="text-[11px] text-paper-500">{new Date(session.created_at).toLocaleString()} · {new Date(session.last_active).toLocaleString()}</div>}</div>{!session.current && <button type="button" className="btn-ghost !min-h-8 !px-2 !py-1 !text-xs" onClick={() => setPending(session)}>{t('shell.sessionReview5')}</button>}</div>)}</div>
      <div className="flex justify-end gap-2 border-t border-night-700 pt-3"><button type="button" className="btn-ghost" onClick={onManage}>{t('shell.sessionReview4')}</button><button type="button" className="btn-lamp" onClick={onClose}>{t('shell.sessionReview6')}</button></div>
    </div>
    {pending && <ConfirmDialog title={t('settings.sessions.title')} message={t('settings.sessions.confirm')} confirmLabel={t('settings.sessions.revoke')} onCancel={() => setPending(null)} onConfirm={() => { const session = pending; setPending(null); revoke(session); }} />}
  </Modal>;
}
