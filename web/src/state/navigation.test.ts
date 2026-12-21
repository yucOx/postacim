import { beforeEach, expect, it } from 'vitest';
import { useAppStore } from './appStore';
import type { BootstrapCommunity } from '../api/types';

beforeEach(() => {
  const community = { id: 'group', channels: [{ id: 'chat', type: 'text' }] } as BootstrapCommunity;
  useAppStore.setState({ communities: [community], view: 'dm', activeDmId: 'private', activeChannelId: null });
});

it('opens a channel from the friend directory or a private chat', () => {
  useAppStore.getState().selectChannel('chat');
  expect(useAppStore.getState()).toMatchObject({
    view: 'community', activeCommunityId: 'group', activeChannelId: 'chat', activeDmId: null,
  });
});

it('ignores a stale channel without leaving the current conversation', () => {
  useAppStore.getState().selectChannel('missing');
  expect(useAppStore.getState()).toMatchObject({ view: 'dm', activeDmId: 'private', activeChannelId: null });
});
