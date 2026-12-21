import { useMemo, useSyncExternalStore } from 'react';
import { useAuthStore } from './authStore';

const key = (owner: string) => 'postacim.aliases.' + owner;
const changed = 'postacim:aliases';
function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(changed, update);
    window.removeEventListener('storage', update);
  };
}

function snapshot(owner?: string) {
  try { return owner ? localStorage.getItem(key(owner)) : null; }
  catch { return null; }
}

export function parseAliases(raw: string | null): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  if (!raw) return aliases;
  try {
    const data: unknown = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const [id, value] of Object.entries(data)) {
        if (typeof value === 'string' && value.trim() && value.length <= 32) aliases.set(id, value.trim());
      }
    }
  } catch { /* malformed device data */ }
  return aliases;
}

export function useFriendAliases() {
  const owner = useAuthStore((s) => s.user?.id);
  const raw = useSyncExternalStore(subscribe, () => snapshot(owner));
  return useMemo(() => parseAliases(raw), [raw]);
}

export function saveAlias(owner: string, friendId: string, value: string): boolean {
  if (!owner || !friendId || value.trim().length > 32) return false;
  try {
    const map = new Map(parseAliases(localStorage.getItem(key(owner))));
    if (value.trim()) map.set(friendId, value.trim());
    else map.delete(friendId);
    if (map.size) localStorage.setItem(key(owner), JSON.stringify(Object.fromEntries(map)));
    else localStorage.removeItem(key(owner));
    window.dispatchEvent(new Event(changed));
    return true;
  } catch { return false; }
}
