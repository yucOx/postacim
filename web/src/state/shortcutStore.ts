import { create } from 'zustand';
import { defaults, validBindings, type Bindings } from '../lib/shortcuts';

const storageKey = 'pgv_shortcuts';
function load() {
  try {
    return validBindings(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
  } catch {
    return defaults;
  }
}

export const useShortcutStore = create<{ bindings: Bindings; save: (bindings: Bindings) => void }>((set) => ({
  bindings: load(),
  save(bindings) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(bindings));
    } catch { /* session-only when storage is disabled */ }
    set({ bindings });
  },
}));
