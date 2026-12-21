import { create } from 'zustand';
import type { IncomingMessage } from '../lib/notify';

interface Notice extends IncomingMessage {
  id: number;
  time: number;
  read: boolean;
}

interface Center {
  owner: string | null;
  items: Notice[];
  reset: (owner: string | null) => void;
  add: (owner: string, message: IncomingMessage) => void;
  read: (channelId?: string) => void;
  clear: () => void;
}

let sequence = 0;
export const useNotificationCenter = create<Center>((set) => ({
  owner: null,
  items: [],
  reset: (owner) => set((s) => s.owner === owner ? s : { owner, items: [] }),
  add: (owner, { channelId, communityId, nick, title, mention }) => set((s) => {
    // Whitelist metadata. Decrypted content must never enter the inbox.
    const notice = { id: ++sequence, time: Date.now(), read: false, channelId, communityId, nick, title, mention };
    return { owner, items: [notice, ...(s.owner === owner ? s.items : [])].slice(0, 50) };
  }),
  read: (channelId) => set((s) => ({
    items: s.items.map((n) => !n.read && (!channelId || n.channelId === channelId) ? { ...n, read: true } : n),
  })),
  clear: () => set({ items: [] }),
}));
