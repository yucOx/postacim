import { useEffect, useState } from 'react';
import { Activity, Check } from 'lucide-react';
import { api } from '../api/client';
import { useT } from '../i18n/I18nProvider';
import { useProfileCoalesceStore } from '../state/profileCoalesceStore';

const banners = {
  amber: 'linear-gradient(120deg,#492732,#b77c40 65%,#f2bd6d)',
  ocean: 'linear-gradient(120deg,#203154,#277692 65%,#68d3c7)',
  violet: 'linear-gradient(120deg,#37215b,#7754b2 65%,#e493ca)',
  forest: 'linear-gradient(120deg,#103435,#28674f 65%,#add675)',
};
type Details = { banner: keyof typeof banners; bio: string; status: string; activity: string };

export function ProfileDetails({ id, edit = false }: { id: string; edit?: boolean }) {
  const { t } = useT();
  const [data, setData] = useState<Details>();
  const [state, setState] = useState<'loading' | 'ready' | 'busy' | 'saved' | 'error' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    setData(undefined);
    setState('loading');
    void api<Details>(`/users/${encodeURIComponent(id)}/profile`).then(profile => {
      if (active) { setData(profile); setState('ready'); }
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [id]);
  if (!data) return edit && state === 'error' ? <p role="alert">{t('profile.loadFail')}</p> : null;
  const banner = <div className="h-14 w-full rounded-xl" style={{ background: banners[data.banner] }} />;
  if (!edit) return <>
    {banner}
    {data.status && <p className="text-sm text-lamp-300 [overflow-wrap:anywhere]">{data.status}</p>}
    {data.activity && <p className="flex items-center gap-2 text-xs text-paper-300 [overflow-wrap:anywhere]"><Activity size={14} className="shrink-0" />{data.activity}</p>}
    {data.bio && <p className="whitespace-pre-wrap text-sm text-paper-200 [overflow-wrap:anywhere]">{data.bio}</p>}
  </>;
  function change(patch: Partial<Details>) {
    setData(current => current && ({ ...current, ...patch }));
    setState('ready');
  }
  return <form className="space-y-3 rounded-xl border border-night-700 p-3" onSubmit={async e => {
    e.preventDefault();
    if (state === 'busy') return;
    setState('busy');
    try {
      await useProfileCoalesceStore.getState().schedule('profile', () => api('/users/me/profile', { method: 'PATCH', body: data }));
      setState('saved');
    } catch { setState('failed'); }
  }}>
    <fieldset className="space-y-2" disabled={state === 'busy'}>
      <legend className="text-sm">{t('profile.banner')}</legend>
      {banner}
      <div className="flex gap-2">
        {Object.entries(banners).map(([name, background], index) =>
          <button type="button" className="flex h-10 flex-1 items-center justify-center rounded-lg border-2 border-transparent aria-pressed:border-paper-50"
            key={name} style={{ background }} aria-pressed={name === data.banner} aria-label={`${t('profile.banner')} ${index + 1}`}
            onClick={() => change({ banner: name as Details['banner'] })}>
            {name === data.banner && <Check size={18} />}
          </button>)}
      </div>
      {(['status', 'activity', 'bio'] as const).map(field => {
        const Input = field === 'bio' ? 'textarea' : 'input';
        return <label key={field} className="block text-xs text-paper-300">{t(`profile.${field}`)}
          <Input className="input mt-1 w-full" maxLength={field === 'bio' ? 180 : 60}
            value={data[field]} onChange={e => change({ [field]: e.currentTarget.value })} />
        </label>;
      })}
      <p className="text-xs text-paper-400">{t('profile.visibility')}</p>
      <button className="btn-lamp w-full">{t(state === 'busy' ? 'profile.saving' : 'profile.save')}</button>
    </fieldset>
    <p role="status" className="text-xs">{state === 'failed' ? t('presence.saveFail') : state === 'saved' ? t('profile.saved') : ''}</p>
  </form>;
}
