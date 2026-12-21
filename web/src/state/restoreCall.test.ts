import { expect, it, vi } from 'vitest';
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
import { useVoiceStore } from './voiceStore';
import { useAppStore } from './appStore';
import { restoreCall } from './restoreCall';

it('restores a manually minimized DM from the separate window', () => {
  useVoiceStore.setState({ isDmCall: true, callState: { phase: 'active', channelId: 'dm' }, pip: true, popoutOpen: true });
  restoreCall();
  expect(useVoiceStore.getState()).toMatchObject({ pip: false, popoutOpen: false });
  expect(useAppStore.getState()).toMatchObject({ view: 'dm', activeDmId: 'dm' });
});

it('returns to the joined voice channel without reconnecting', () => {
  const select = vi.spyOn(useAppStore.getState(), 'selectChannel');
  useVoiceStore.setState({ isDmCall: false, joinedChannelId: 'voice', pip: true, popoutOpen: true });
  restoreCall();
  expect(select).toHaveBeenCalledWith('voice');
  expect(useVoiceStore.getState()).toMatchObject({ pip: false, popoutOpen: false, joinedChannelId: 'voice' });
  select.mockRestore();
});
