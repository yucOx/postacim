// stream_watch izleyici haritası redüseri (applyStreamWatch) — wireEvents
// işleyicisinin çağırdığı saf fonksiyon: ekleme, kapatma, boş kalan
// yayıncı/kanal kaydının düşmesi ve referans kararlılığı.
import { describe, expect, it } from 'vitest';
import { applyStreamWatch, rekeyStaffTextChannels } from './appStore';

const on = (channel: string, streamer: string, watcher: string) => ({
  channel_id: channel,
  streamer,
  watcher,
  on: true,
});
const off = (channel: string, streamer: string, watcher: string) => ({
  ...on(channel, streamer, watcher),
  on: false,
});

describe('applyStreamWatch', () => {
  it('device revocation rotates every staff-managed text channel', async () => {
    const calls: [string, string[]][] = [];
    await rekeyStaffTextChannels([
      { id: 'owned', role: 'owner', channels: [{ id: 'text-1', type: 'text' }, { id: 'voice-1', type: 'voice' }] },
      { id: 'admin', role: 'admin', channels: [{ id: 'text-2', type: 'text' }] },
      { id: 'member', role: 'member', channels: [{ id: 'text-3', type: 'text' }] },
    ], async (communityId, channelIds) => { calls.push([communityId, channelIds]); });
    expect(calls).toEqual([['owned', ['text-1']], ['admin', ['text-2']]]);
  });
  it('izleyici ekler — kanal/yayıncı yuvaları gerekirse oluşur', () => {
    const m = applyStreamWatch({}, on('ch1', 'str1', 'w1'));
    expect(m).toEqual({ ch1: { str1: ['w1'] } });
    const m2 = applyStreamWatch(m, on('ch1', 'str2', 'w2'));
    expect(m2).toEqual({ ch1: { str1: ['w1'], str2: ['w2'] } });
    const m3 = applyStreamWatch(m2, on('ch2', 'str1', 'w1'));
    expect(m3).toEqual({ ch1: { str1: ['w1'], str2: ['w2'] }, ch2: { str1: ['w1'] } });
  });

  it('aynı izleyicinin tekrar on sinyali idempotent', () => {
    const m = applyStreamWatch(applyStreamWatch({}, on('ch1', 'str1', 'w1')), on('ch1', 'str1', 'w1'));
    expect(m).toEqual({ ch1: { str1: ['w1'] } });
  });

  it('off izleyiciyi düşürür; son izleyici gidince yayıncı ve kanal kaydı da düşer', () => {
    const m = applyStreamWatch(
      applyStreamWatch(applyStreamWatch({}, on('ch1', 'str1', 'w1')), on('ch1', 'str1', 'w2')),
      on('ch1', 'str2', 'w3'),
    );
    const m2 = applyStreamWatch(m, off('ch1', 'str1', 'w1'));
    expect(m2).toEqual({ ch1: { str1: ['w2'], str2: ['w3'] } });
    const m3 = applyStreamWatch(m2, off('ch1', 'str1', 'w2'));
    expect(m3).toEqual({ ch1: { str2: ['w3'] } });
    const m4 = applyStreamWatch(m3, off('ch1', 'str2', 'w3'));
    expect(m4).toEqual({});
  });

  it('değişiklik yoksa aynı referansı döndürür (gereksiz re-render yok)', () => {
    const m = applyStreamWatch({}, on('ch1', 'str1', 'w1'));
    expect(applyStreamWatch(m, on('ch1', 'str1', 'w1'))).toBe(m);
    expect(applyStreamWatch(m, off('ch1', 'str1', 'yabancı'))).toBe(m);
    // boş kanal düşürme yolunda da: kanal zaten yoksa dokunmaz
    expect(applyStreamWatch({}, off('yok', 'str1', 'w1'))).toEqual({});
  });

  it('kanallar birbirinden izole — ch1 kapanışı ch2 ye dokunmaz', () => {
    const m = applyStreamWatch(applyStreamWatch({}, on('ch1', 'str1', 'w1')), on('ch2', 'str1', 'w1'));
    const m2 = applyStreamWatch(m, off('ch1', 'str1', 'w1'));
    expect(m2).toEqual({ ch2: { str1: ['w1'] } });
  });
});
