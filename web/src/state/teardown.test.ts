// tam sökülme: canlı DM araması bitince karşı tarafa call:cancel gider.
// Eski hata: ses odasına geçerken (onaylı "aramayı bitir ve katıl") yalnız
// yerel oda kapanıyordu — karşı taraf tek başına "görüşme sürüyor" ekranında
// asılı kalıyordu.
import { describe, expect, it, vi, beforeEach } from 'vitest';
// node ortamında AudioWorkletNode yok — RNNoise modülünü sahtele
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
const sent: unknown[] = [];
vi.mock('../ws/socket', () => ({
  wsSend: (m: unknown) => sent.push(m),
  onServerEvent: () => () => {},
  onWsStatus: () => () => {},
  lastCloseInfo: () => null,
}));
import type { Room } from 'livekit-client';
import { useVoiceStore } from './voiceStore';

const fakeRoom = (): Room =>
  ({
    localParticipant: { getTrackPublication: () => null },
    disconnect: vi.fn(),
  }) as unknown as Room;

const DM = 'dm_test';

const reset = (phase: 'ringing' | 'incoming' | 'active' | 'ended'): void => {
  sent.length = 0;
  useVoiceStore.setState({
    room: fakeRoom(),
    joinedChannelId: DM,
    isDmCall: true,
    callState: { phase, channelId: DM },
    micOn: true,
  });
};

describe('teardownAll — DM araması karşıya bildirilir', () => {
  beforeEach(() => {
    useVoiceStore.setState({ room: null, joinedChannelId: null, isDmCall: false, callState: null });
  });

  it.each(['ringing', 'active'] as const)('%s fazındaki aramayı iptal eder', (phase) => {
    reset(phase);
    useVoiceStore.getState().teardownAll();
    expect(sent).toEqual([{ type: 'call:cancel', channel_id: DM }]);
    const s = useVoiceStore.getState();
    expect(s.room).toBeNull();
    expect(s.isDmCall).toBe(false);
    expect(s.callState).toBeNull();
  });

  it("'incoming' fazında iptal yollamaz — bu yol aramayı KABUL eden teardown", () => {
    reset('incoming');
    useVoiceStore.getState().teardownAll(true);
    expect(sent).toEqual([]);
    // keepCallState: başarısız bağlantıda afişten yeniden denenebilsin
    expect(useVoiceStore.getState().callState?.phase).toBe('incoming');
  });

  it('topluluk ses odasında yalnız voice_state left yollar', () => {
    sent.length = 0;
    useVoiceStore.setState({
      room: fakeRoom(),
      joinedChannelId: 'ch_voice',
      isDmCall: false,
      callState: null,
    });
    useVoiceStore.getState().teardownAll();
    expect(sent).toEqual([{ type: 'voice_state', channel_id: 'ch_voice', state: 'left' }]);
  });
});
