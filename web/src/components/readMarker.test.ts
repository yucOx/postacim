import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../state/appStore';
import { addRenewal, lastRealMessageId, useChatStore } from '../state/chatStore';
import { useDmChatStore } from '../state/dmChatStore';
import { useUnreadStore } from '../state/unreadStore';
import * as scroll from './ChatScroll';
import ChatView from './ChatView';
import DmChat from './DmChat';

// Static React rendering has no layout phase. Mount the real scroll hook
// against a visible list, then run its layout effect after rendering.
vi.mock('./Composer', () => ({ default: () => null }));
vi.mock('../state/voiceStore', () => ({ useVoiceStore: (select: Function) => select({ dmPeerInCall: {} }) }));
const layout = vi.hoisted(() => vi.fn());
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(), useLayoutEffect: layout,
}));

afterEach(() => {
  delete useChatStore.getInitialState().messages.channel;
  delete useDmChatStore.getInitialState().messages.dm;
  useAppStore.getInitialState().dms.length = 0;
  useUnreadStore.setState({ readMap: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  layout.mockClear();
});

it.each(['channel', 'dm'])('%s marks the last real message read after a renewal', (id) => {
  const messages = addRenewal(id, 'Peer sohbet anahtarını yeniledi', [
    { id: 41, channelId: id, senderId: 'peer', nick: 'Peer', sentAt: 1, body: 'hello', reactions: [] },
    { id: 42, channelId: id, senderId: 'peer', nick: 'Peer', sentAt: 2, body: 'next', reactions: [] },
  ]);
  const store = id === 'channel' ? useChatStore : useDmChatStore;
  // Zustand reads the initial snapshot during server rendering.
  const snapshot = store.getInitialState();
  snapshot.messages[id] = messages;
  if (id === 'dm') useAppStore.getInitialState().dms.push({
    id, peer: { id: 'peer', nick: 'Peer' }, key_version: 1, my_wrapped_key: null, last_message_at: null,
  });
  const markRead = vi.spyOn(useUnreadStore.getInitialState(), 'markRead');
  const useScroll = scroll.useChatScroll;
  let mount!: React.EffectCallback;
  vi.spyOn(scroll, 'useChatScroll').mockImplementation((...args) => {
    const result = useScroll(...args);
    mount = layout.mock.calls.at(-1)![0];
    result.scrollRef.current = Object.assign(new EventTarget(), { clientHeight: 300, scrollHeight: 600 }) as HTMLDivElement;
    return result;
  });
  renderToStaticMarkup(id === 'channel'
    ? React.createElement(ChatView, { channelId: id, channelName: 'Channel' })
    : React.createElement(DmChat, { dmId: id }));
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const cleanup = mount();
  cleanup?.();
  expect(markRead).toHaveBeenCalledExactlyOnceWith(id, 42);
  expect(useUnreadStore.getState().readMap[id]).toBe(42);
});

it('skips system rows and nonpositive placeholders, including histories without real messages', () => {
  const localRows = [{ id: 58, system: true }, { id: -1 }, { id: 0 }];
  expect(lastRealMessageId([])).toBe(0);
  expect(lastRealMessageId(localRows)).toBe(0);
  expect(lastRealMessageId([{ id: 42 }, ...localRows])).toBe(42);
});
