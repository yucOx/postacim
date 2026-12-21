import { useAppStore } from './appStore';
import { useVoiceStore } from './voiceStore';

export function restoreCall() {
  const { isDmCall, callState, joinedChannelId } = useVoiceStore.getState();
  useVoiceStore.setState({ pip: false, popoutOpen: false });
  const app = useAppStore.getState();
  if (isDmCall && callState) app.openDmChat(callState.channelId);
  else if (joinedChannelId) app.selectChannel(joinedChannelId);
}
