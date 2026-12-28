import { beforeEach, describe, expect, it, vi } from 'vitest';

let emit: ((event: Record<string, unknown>) => void) | undefined;
vi.mock('../ws/socket', () => ({
  onServerEvent: (handler: (event: Record<string, unknown>) => void) => { emit = handler; return () => {}; },
  onWsStatus: () => () => {}, wsSend: vi.fn(),
}));
vi.mock('../lib/signkeys', () => ({ getSignKeys: () => [new Uint8Array([7])] }));
vi.mock('../crypto/sodium', () => ({ sodium: { crypto_sign_verify_detached: () => true } }));
vi.mock('../lib/noiseFilter', () => ({ createRnnoiseProcessor: vi.fn() }));

import { useVoiceStore } from './voiceStore';

beforeEach(() => {
  useVoiceStore.setState({
    joinedChannelId: 'room-1', isDmCall: false,
    room: { remoteParticipants: new Map([['announced-user', {}]]) } as never,
    attested: {},
  });
  emit = undefined;
});

describe('O5 voice attestation identity binding', () => {
  const event = (identity: string, user_id = 'announced-user') => ({
    type: 'voice:attest', channel_id: 'room-1', user_id, identity,
    payload: JSON.stringify({ room: 'room-1', identity, ts: Date.now() }), signature: '00'.repeat(64),
  });

  it('does not verify or silently accept a signed identity that differs from announced user_id', async () => {
    useVoiceStore.getState().wire();
    emit?.(event('announced-user', 'different-user'));
    await Promise.resolve();
    expect(useVoiceStore.getState().attested['announced-user']).toBeUndefined();
    expect(useVoiceStore.getState().error).toMatch(/identity|verify|warning/i);
  });

  it('verifies matching announced identity as positive control', async () => {
    useVoiceStore.getState().wire();
    emit?.(event('announced-user', 'announced-user'));
    await Promise.resolve();
    expect(useVoiceStore.getState().attested['announced-user']).toBe(true);
  });
});
