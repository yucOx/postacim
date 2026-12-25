import { create } from 'zustand';

export type ProfileCoalesceKind = 'avatar' | 'profile';
const KEY = 'postacim.profileCoalesce';
const MIN_WINDOW = 60_000;
const MAX_WINDOW = 120_000;

function load(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

interface Pending {
  run: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface ProfileCoalesceState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  schedule: (kind: ProfileCoalesceKind, run: () => Promise<void>, random?: () => number) => Promise<void>;
}

const pending = new Map<ProfileCoalesceKind, Pending>();
const timers = new Map<ProfileCoalesceKind, ReturnType<typeof setTimeout>>();

export const profileCoalesceDelay = (random = Math.random): number =>
  MIN_WINDOW + Math.floor(Math.min(1 - Number.EPSILON, Math.max(0, random())) * (MAX_WINDOW - MIN_WINDOW + 1));

export const useProfileCoalesceStore = create<ProfileCoalesceState>((set, get) => ({
  enabled: load(),
  setEnabled: (enabled) => {
    try { localStorage.setItem(KEY, enabled ? '1' : '0'); } catch { /* memory-only fallback */ }
    set({ enabled });
  },
  schedule: (kind, run, random = Math.random) => {
    if (!get().enabled) return run();
    const previous = pending.get(kind);
    previous?.resolve();
    return new Promise<void>((resolve, reject) => {
      pending.set(kind, { run, resolve, reject });
      if (!timers.has(kind)) {
        timers.set(kind, setTimeout(async () => {
          timers.delete(kind);
          const item = pending.get(kind);
          pending.delete(kind);
          if (!item) return;
          try { await item.run(); item.resolve(); } catch (error) { item.reject(error); }
        }, profileCoalesceDelay(random)));
      }
    });
  },
}));
