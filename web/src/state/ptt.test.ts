// push-to-talk mantığı — tuş korumaları (yazı alanı odak, repeat, yanlış
// tuş), mod geçişleri ve mikrofon varsayılanı. LiveKit Room'u küçük bir
// sahteyle temsil ediyoruz (setMicrophoneEnabled + getTrackPublication);
// mute/unmute yolu zaten LocalParticipant API'si.
import { describe, expect, it, beforeEach, vi } from 'vitest';
// node ortamında AudioWorkletNode yok — RNNoise modülünü sahtele
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: () => null }));
import type { Room } from 'livekit-client';
import {
  useVoiceStore,
  handlePttKeyDown,
  handlePttKeyUp,
  isTextEntryTarget,
  applyPttJoinDefault,
} from './voiceStore';
import { useSettingsStore, pttKeyLabel } from './settingsStore';

const fakeRoom = (): Room =>
  ({
    localParticipant: {
      setMicrophoneEnabled: vi.fn(async () => undefined),
      getTrackPublication: () => null,
    },
  }) as unknown as Room;

const resetStores = (): void => {
  useVoiceStore.setState({ room: null, pushToTalk: false, pttActive: false, micOn: false });
  useSettingsStore.setState({ pushToTalk: false, pttKey: 'Space' });
};

const keyEvent = (code: string, extra?: { repeat?: boolean; key?: string }) => ({
  code,
  key: extra?.key ?? (code === 'Space' ? ' ' : code),
  repeat: extra?.repeat ?? false,
  preventDefault: vi.fn(),
});

describe('isTextEntryTarget', () => {
  it('yazı alanlarını tanır', () => {
    expect(isTextEntryTarget({ tagName: 'INPUT', isContentEditable: false } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'TEXTAREA', isContentEditable: false } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'SELECT', isContentEditable: false } as HTMLElement)).toBe(true);
    expect(isTextEntryTarget({ tagName: 'DIV', isContentEditable: true } as HTMLElement)).toBe(true);
  });

  it('normal elemanlarda tetiklenmez', () => {
    expect(isTextEntryTarget({ tagName: 'DIV', isContentEditable: false } as HTMLElement)).toBe(false);
    expect(isTextEntryTarget({ tagName: 'BUTTON', isContentEditable: false } as HTMLElement)).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
    expect(isTextEntryTarget(undefined)).toBe(false);
  });
});

describe('handlePttKeyDown', () => {
  beforeEach(() => {
    resetStores();
    vi.stubGlobal('document', { activeElement: null });
  });

  it.each(['ctrlKey', 'metaKey', 'altKey', 'isComposing', 'defaultPrevented'])(
    '%s etkinken kısayol mikrofonu açmaz', flag => {
      useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true });
      useSettingsStore.setState({ pttKey: 'KeyK' });
      handlePttKeyDown({ ...keyEvent('KeyK'), [flag]: true });
      expect(useVoiceStore.getState().pttActive).toBe(false);
    },
  );

  it('tuş basılıyken mikrofonu açar (pttActive + micOn)', async () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true });
    handlePttKeyDown(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(true);
    await vi.waitFor(() => expect(useVoiceStore.getState().micOn).toBe(true));
  });

  it('odak textarea/input/contenteditable iken tetiklenmez', () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true });
    vi.stubGlobal('document', {
      activeElement: { tagName: 'TEXTAREA', isContentEditable: false },
    });
    handlePttKeyDown(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
    vi.stubGlobal('document', {
      activeElement: { tagName: 'DIV', isContentEditable: true },
    });
    handlePttKeyDown(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });

  it('keydown repeat yutulur — zaten açıksa da yeni basış sayılmaz', () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true, pttActive: true });
    handlePttKeyDown(keyEvent('Space', { repeat: true }));
    // pttActive baştan true olduğundan guard zaten keser; repeat bayrağı
    // tek başına da kesmeli (pttActive=false ile denenir)
    useVoiceStore.setState({ pttActive: false });
    handlePttKeyDown(keyEvent('Space', { repeat: true }));
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });

  it('yanlış tuş tetiklemez; code veya key eşleşmesi yeter', () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true });
    handlePttKeyDown(keyEvent('KeyV'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });

  it('PTT kapalıyken veya odada değilken tetiklenmez', () => {
    useVoiceStore.setState({ room: fakeRoom() });
    handlePttKeyDown(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
    useVoiceStore.setState({ pushToTalk: true, room: null });
    handlePttKeyDown(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });
});

describe('handlePttKeyUp', () => {
  beforeEach(() => {
    resetStores();
    vi.stubGlobal('document', { activeElement: null });
  });

  it('eşleşen tuş bırakılınca kapatır', async () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true, pttActive: true, micOn: true });
    handlePttKeyUp(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
    await vi.waitFor(() => expect(useVoiceStore.getState().micOn).toBe(false));
  });

  it('başka tuşun bırakılışı yayını kesmez', () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true, pttActive: true, micOn: true });
    handlePttKeyUp(keyEvent('KeyV'));
    expect(useVoiceStore.getState().pttActive).toBe(true);
  });

  it('oda kapandıktan sonra gelen keyup pttActive takılı bırakmaz', () => {
    useVoiceStore.setState({ room: fakeRoom(), pushToTalk: true, pttActive: true, micOn: true });
    useVoiceStore.setState({ room: null }); // leave/disconnect
    handlePttKeyUp(keyEvent('Space'));
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });
});

describe('PTT mod geçişleri', () => {
  beforeEach(() => {
    resetStores();
    vi.stubGlobal('document', { activeElement: null });
  });

  it('setPushToTalk ayarı kalıcı yapar ve iki store senkron kalır', () => {
    useVoiceStore.getState().setPushToTalk(true);
    expect(useVoiceStore.getState().pushToTalk).toBe(true);
    expect(useSettingsStore.getState().pushToTalk).toBe(true);
    useVoiceStore.getState().setPushToTalk(false);
    expect(useVoiceStore.getState().pushToTalk).toBe(false);
    expect(useSettingsStore.getState().pushToTalk).toBe(false);
  });

  it('setPttActive guardsuz çağrıda hiçbir şey yapmaz', async () => {
    await useVoiceStore.getState().setPttActive(true);
    expect(useVoiceStore.getState().pttActive).toBe(false);
  });

  it('toggleMic PTT açıkken no-op', async () => {
    const room = fakeRoom();
    useVoiceStore.setState({ room, pushToTalk: true, micOn: false });
    await useVoiceStore.getState().toggleMic();
    expect(useVoiceStore.getState().micOn).toBe(false);
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });
});

describe('oda katılım PTT varsayılanı', () => {
  beforeEach(() => resetStores());

  it('PTT açıksa katılımda mikrofon susturulur (micOn kapalı, track mute)', () => {
    const room = fakeRoom();
    useVoiceStore.setState({ room, pushToTalk: true, micOn: true });
    applyPttJoinDefault(room);
    expect(useVoiceStore.getState().micOn).toBe(false);
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false);
  });

  it('PTT kapalıysa dokunmaz', () => {
    const room = fakeRoom();
    useVoiceStore.setState({ room, pushToTalk: false, micOn: true });
    applyPttJoinDefault(room);
    expect(useVoiceStore.getState().micOn).toBe(true);
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });
});

describe('pttKeyLabel', () => {
  it('code biçimini okunur tuşa çevirir', () => {
    expect(pttKeyLabel('Space')).toBe('Space');
    expect(pttKeyLabel('KeyV')).toBe('V');
    expect(pttKeyLabel('Digit3')).toBe('3');
  });
});

describe('kulaklık ve mikrofon', () => {
  beforeEach(() => {
    resetStores();
    useVoiceStore.setState({ room: fakeRoom(), deafened: false, volume: 0.6 });
  });

  it('mikrofon açıksa susturur, tekrar açınca geri getirir', async () => {
    useVoiceStore.setState({ micOn: true });
    const { toggleDeafen, room } = useVoiceStore.getState();
    await toggleDeafen();
    expect(useVoiceStore.getState()).toMatchObject({ deafened: true, micOn: false });
    await toggleDeafen();
    expect(useVoiceStore.getState()).toMatchObject({ deafened: false, micOn: true, volume: 0.6 });
    expect(vi.mocked(room!.localParticipant.setMicrophoneEnabled).mock.calls.map(([on]) => on)).toEqual([false, true]);
  });

  it('önceden kapalı mikrofonu açmaz, ses ayarı kilidi kaldırmaz', async () => {
    const { toggleDeafen, toggleMic, setVolume, room } = useVoiceStore.getState();
    await toggleDeafen();
    setVolume(0.3);
    await toggleMic();
    expect(useVoiceStore.getState()).toMatchObject({ deafened: true, micOn: false });
    await toggleDeafen();
    expect(useVoiceStore.getState()).toMatchObject({ deafened: false, micOn: false, volume: 0.3 });
    expect(room!.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it('bas-konuş tuşu yeniden basılmadan yayın başlamaz', async () => {
    useVoiceStore.setState({ pushToTalk: true, pttActive: true, micOn: true });
    const { toggleDeafen, setPttActive, room } = useVoiceStore.getState();
    await toggleDeafen();
    await setPttActive(true);
    await toggleDeafen();
    expect(useVoiceStore.getState()).toMatchObject({ pttActive: false, micOn: false });
    expect(room!.localParticipant.setMicrophoneEnabled).toHaveBeenCalledTimes(1);
    await setPttActive(true);
    expect(useVoiceStore.getState().micOn).toBe(true);
  });

  it('hızlı mikrofon açma ve kulaklık kapatma işlemlerini sırayla uygular', async () => {
    const { toggleMic, toggleDeafen, room } = useVoiceStore.getState();
    await Promise.all([toggleMic(), toggleDeafen()]);
    expect(useVoiceStore.getState()).toMatchObject({ micOn: false, deafened: true });
    expect(vi.mocked(room!.localParticipant.setMicrophoneEnabled).mock.calls.map(([on]) => on)).toEqual([true, false]);
  });

  it('önceki odada bekleyen işlem yeni odayı etkilemez', async () => {
    const pending = useVoiceStore.getState().toggleDeafen();
    useVoiceStore.setState({ room: fakeRoom() });
    await pending;
    expect(useVoiceStore.getState().deafened).toBe(false);
  });
});
