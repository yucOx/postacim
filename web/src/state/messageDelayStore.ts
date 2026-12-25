import { create } from 'zustand';

export type MessageDelay = 0 | 1000 | 5000;
const KEY = 'postacim.msgDelay';
const VALUES = new Set<MessageDelay>([0, 1000, 5000]);

function load(): MessageDelay {
  try {
    const n = Number(localStorage.getItem(KEY));
    return VALUES.has(n as MessageDelay) ? n as MessageDelay : 0;
  } catch { return 0; }
}

interface MessageDelayState {
  delay: MessageDelay;
  setDelay: (delay: MessageDelay) => void;
}

export const useMessageDelayStore = create<MessageDelayState>((set) => ({
  delay: load(),
  setDelay: (delay) => {
    try { localStorage.setItem(KEY, String(delay)); } catch { /* memory-only fallback */ }
    set({ delay });
  },
}));

export function messageDelayMs(): MessageDelay {
  return useMessageDelayStore.getState().delay;
}

export function waitMessageDelay(random = Math.random): Promise<void> {
  const max = messageDelayMs();
  if (!max) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, Math.floor(random() * (max + 1))));
}
