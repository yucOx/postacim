import { expect, it, vi } from 'vitest';
import { RoomEvent } from 'livekit-client';
import { useVoiceStore } from './voiceStore';
import { toast } from '../components/Toast';

vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: vi.fn() }));
vi.mock('../api/client', () => ({ api: async () => ({}) }));
vi.mock('./appStore', () => ({ useAppStore: { getState: () => ({ ensureChannelKey: async () => new Uint8Array(32) }) } }));
vi.mock('../crypto/dhratchet', () => ({ dhVoiceKeyAnchor: () => new Uint8Array(32) }));
vi.mock('../lib/sound', () => ({ playSound: vi.fn(), stopRing: vi.fn() }));
vi.mock('../components/Toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('../ws/socket', () => ({ wsSend: vi.fn(), onWsStatus: vi.fn() }));
vi.mock('livekit-client/e2ee-worker?worker&inline', () => ({ default: class {} }));
vi.mock('livekit-client', async (original) => {
  const { EventEmitter } = await import('node:events');
  return {
    ...await original<typeof import('livekit-client')>(),
    ExternalE2EEKeyProvider: class { async setKey() {} },
    Room: class extends EventEmitter {
      localParticipant = { identity: 'me', isLocal: true, setMicrophoneEnabled: vi.fn(), getTrackPublication: vi.fn() };
      remoteParticipants = new Map();
      async setE2EEEnabled() {}
      async connect() {}
    },
  };
});

it('isolates remote media, stays joined and warns, leaves on local or unattributed failure', async () => {
  const leave = vi.fn();
  useVoiceStore.setState({ leave });
  await useVoiceStore.getState().join('room');
  const room = useVoiceStore.getState().room!;
  const publication = () => ({ setSubscribed: vi.fn() });
  const audio = publication(), video = publication(), healthy = publication();
  const remote = { identity: 'peer', isLocal: false, trackPublications: new Map([['a', audio], ['v', video]]) };
  room.remoteParticipants.set('peer', remote as never);
  room.remoteParticipants.set('other', { trackPublications: new Map([['a', healthy]]) } as never);
  room.emit(RoomEvent.EncryptionError, new Error(), remote as never);
  expect(leave).not.toHaveBeenCalled();
  expect(useVoiceStore.getState().room).toBe(room);
  expect(audio.setSubscribed).toHaveBeenCalledWith(false);
  expect(video.setSubscribed).toHaveBeenCalledWith(false);
  expect(healthy.setSubscribed).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('peer'));
  const replacement = publication();
  room.emit(RoomEvent.TrackPublished, replacement as never, remote as never);
  expect(replacement.setSubscribed).toHaveBeenCalledWith(false);
  // leaving and coming back clears the exclusion; a still-wrong key restores it
  room.emit(RoomEvent.ParticipantDisconnected, remote as never);
  const back = { ...remote, trackPublications: new Map([['a', publication()]]) };
  room.remoteParticipants.set('peer', back as never);
  const returned = publication();
  room.emit(RoomEvent.TrackPublished, returned as never, back as never);
  expect(returned.setSubscribed).not.toHaveBeenCalled();
  room.emit(RoomEvent.EncryptionError, new Error(), back as never);
  expect(back.trackPublications.get('a')!.setSubscribed).toHaveBeenCalledWith(false);
  expect(leave).not.toHaveBeenCalled();
  room.emit(RoomEvent.EncryptionError, new Error(), room.localParticipant);
  expect(leave).toHaveBeenCalledTimes(1);
  room.emit(RoomEvent.EncryptionError, new Error());
  expect(leave).toHaveBeenCalledTimes(2);
});
