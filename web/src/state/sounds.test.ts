// Discord mantığı: PTT basılıyken/bırakılınca kendi geri bildirim sesi,
// başkasının yayın başlaması/bitmesi ayrı ses. (Discord envanteri: ptt_start,
// ptt_stop, stream_started, stream_ended.) Başkasının mikrofon açıp kapatmasına
// ses YOK — Discord'da da yok; PTT kullanan biri her tuş basışında herkese
// bip dinletirdi.
import { describe, expect, it, vi, beforeEach } from 'vitest';
// node ortamında AudioWorkletNode yok — RNNoise modülünü sahtele
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
vi.mock('../lib/sound', () => ({ playSound: vi.fn(), startRing: vi.fn(), stopRing: vi.fn() }));
import { Track, RoomEvent, type Room, type RemoteTrackPublication, type RemoteParticipant } from 'livekit-client';
import { playSound } from '../lib/sound';
import { attachStreamSounds, useVoiceStore } from './voiceStore';

const played = vi.mocked(playSound);

/** sahte Room: 'on' dinleyicilerini olay adına göre saklar */
function fakeRoom() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const remoteParticipants = new Map<string, RemoteParticipant>();
  const room = {
    on: (ev: string, fn: (...args: unknown[]) => void) => handlers.set(ev, fn),
    remoteParticipants,
  } as unknown as Room;
  const emit = (ev: string, ...args: unknown[]): void => handlers.get(ev)?.(...args);
  return { room, handlers, remoteParticipants, emit };
}

const pub = (source: Track.Source) => ({ source }) as unknown as RemoteTrackPublication;
const peer = (identity: string, withShare: boolean): RemoteParticipant =>
  ({
    identity,
    isLocal: false,
    getTrackPublication: (src: Track.Source) => (src === Track.Source.ScreenShare && withShare ? pub(src) : undefined),
  }) as unknown as RemoteParticipant;
const localPeer = (): RemoteParticipant => ({ ...peer('ben', true), isLocal: true }) as RemoteParticipant;

beforeEach(() => played.mockClear());

describe('attachStreamSounds — başkasının yayını', () => {
  it('uzak ekran paylaşımı yayınlanınca stream sesi', () => {
    const f = fakeRoom();
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackPublished, pub(Track.Source.ScreenShare), peer('ali', true));
    expect(played).toHaveBeenCalledTimes(1);
    expect(played).toHaveBeenCalledWith('stream');
  });

  it("kendi yayınım ve kamera/mikrofon track'i için ses yok", () => {
    const f = fakeRoom();
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackPublished, pub(Track.Source.ScreenShare), localPeer());
    f.emit(RoomEvent.TrackPublished, pub(Track.Source.Camera), peer('ali', false));
    expect(played).not.toHaveBeenCalled();
  });

  it('odada zaten canlı uzak yayın varken ikinci yayın için ses yok', () => {
    const f = fakeRoom();
    f.remoteParticipants.set('veli', peer('veli', true));
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackPublished, pub(Track.Source.ScreenShare), peer('ali', true));
    expect(played).not.toHaveBeenCalled();
  });

  it('izlenen yayın bitince streamEnd sesi', () => {
    const f = fakeRoom();
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackUnpublished, pub(Track.Source.ScreenShare), peer('ali', true));
    expect(played).toHaveBeenCalledTimes(1);
    expect(played).toHaveBeenCalledWith('streamEnd');
  });

  it('başka uzak yayın hâlâ canlıysa bitiş sesi yok (hâlâ izleniyor)', () => {
    const f = fakeRoom();
    f.remoteParticipants.set('veli', peer('veli', true));
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackUnpublished, pub(Track.Source.ScreenShare), peer('ali', true));
    expect(played).not.toHaveBeenCalled();
  });

  it('kendi paylaşımımı durdurunca streamEnd yok (kendi streamOff sesi var)', () => {
    const f = fakeRoom();
    attachStreamSounds(f.room);
    f.emit(RoomEvent.TrackUnpublished, pub(Track.Source.ScreenShare), localPeer());
    expect(played).not.toHaveBeenCalled();
  });
});

describe('PTT sesleri', () => {
  const fakeRoomWithMic = (): Room =>
    ({
      localParticipant: { setMicrophoneEnabled: vi.fn(async () => undefined), getTrackPublication: () => null },
      disconnect: vi.fn(),
    }) as unknown as Room;

  beforeEach(() => {
    useVoiceStore.setState({ pushToTalk: true, pttActive: false, room: fakeRoomWithMic() });
  });

  it('tuşa basınca pttStart, bırakınca pttStop', async () => {
    await useVoiceStore.getState().setPttActive(true);
    expect(played).toHaveBeenCalledTimes(1);
    expect(played).toHaveBeenLastCalledWith('pttStart');
    await useVoiceStore.getState().setPttActive(false);
    expect(played).toHaveBeenCalledTimes(2);
    expect(played).toHaveBeenLastCalledWith('pttStop');
  });

  it('mikrofon açılamadıysa başlangıç sesi yok', async () => {
    const room = {
      localParticipant: { setMicrophoneEnabled: vi.fn(async () => { throw new Error('no mic'); }), getTrackPublication: () => null },
    } as unknown as Room;
    useVoiceStore.setState({ room });
    await useVoiceStore.getState().setPttActive(true);
    expect(played).not.toHaveBeenCalled();
  });
});
