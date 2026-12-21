import { useState } from 'react';
import { inboxCopy } from '../i18n/inbox';
import { useI18nStore } from '../i18n/store';
import { useAuthStore } from '../state/authStore';
import { saveAlias, useFriendAliases } from '../state/friendAliases';

export default function FriendAliasEditor({ friendId }: { friendId: string }) {
  const owner = useAuthStore((s) => s.user?.id);
  const alias = useFriendAliases().get(friendId) ?? '';
  return owner ? <Editor key={JSON.stringify([owner, friendId, alias])} {...{ owner, friendId, alias }} /> : null;
}

function Editor({ owner, friendId, alias }: { owner: string; friendId: string; alias: string }) {
  const copy = inboxCopy[useI18nStore((s) => s.locale)];
  const [value, setValue] = useState(alias);
  const [failed, setFailed] = useState(false);
  return (
    <form className="mb-3 space-y-2 border-b border-night-700 pb-3 text-left"
      onSubmit={(event) => { event.preventDefault(); setFailed(!saveAlias(owner, friendId, value)); }}>
      <label className="block text-sm font-semibold text-paper-100">
        {copy.alias}
        <input className="input mt-2" autoComplete="off" maxLength={32} value={value}
          onChange={(event) => setValue(event.target.value)} />
      </label>
      <p className="text-xs text-paper-400">{copy.hint}</p>
      {failed && <p role="alert" className="text-sm text-stamp-400">{copy.failed}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {alias && <button type="button" className="btn-ghost min-h-10"
          onClick={() => setFailed(!saveAlias(owner, friendId, ''))}>{copy.remove}</button>}
        <button className="btn-lamp min-h-10" disabled={value.trim() === alias}>{copy.save}</button>
      </div>
    </form>
  );
}
