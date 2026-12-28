import { b64, unb64 } from '../crypto/bytes';
import { sodium, sodiumReady } from '../crypto/sodium';

export interface WrappedKeyEnvelope {
  channel_id: string;
  key_version: number;
  recipient_user_id?: string;
  user_id?: string;
  wrapped_key: string;
  signer_id?: string | null;
  signature?: string | null;
}

export interface SignedWrappedKey {
  user_id: string;
  wrapped_key: string;
  signer_id: string;
  signature: string;
}

const payload = (channelId: string, version: number, recipient: string, wrapped: string): Uint8Array => {
  const digest = sodium.crypto_hash_sha256(new TextEncoder().encode(wrapped));
  return new TextEncoder().encode(`pgv-key-sig:v1|${channelId}|${version}|${recipient}|${b64(digest)}`);
};

export function signWrappedKey(
  channelId: string,
  keyVersion: number,
  recipientUserId: string,
  wrappedKey: string,
  signerId: string,
  signPrivateKey: Uint8Array,
): SignedWrappedKey {
  return {
    user_id: recipientUserId,
    wrapped_key: wrappedKey,
    signer_id: signerId,
    signature: b64(sodium.crypto_sign_detached(payload(channelId, keyVersion, recipientUserId, wrappedKey), signPrivateKey)),
  };
}

export interface VerifyEnvelopeOptions {
  selfUserId?: string;
  memberIds: string[];
  dmPeerId?: string;
  verifiedSignKeys: Uint8Array[] | null;
}

export type EnvelopeVerification = 'valid' | 'legacy' | 'invalid';

export function verifyWrappedKey(
  envelope: WrappedKeyEnvelope,
  opts: VerifyEnvelopeOptions,
): EnvelopeVerification {
  if (!envelope.signature || !envelope.signer_id) return 'legacy';
  const recipient = envelope.recipient_user_id ?? envelope.user_id;
  if (!recipient) return 'invalid';
  const signerAllowed = opts.memberIds.includes(envelope.signer_id)
    && (!opts.dmPeerId || envelope.signer_id === opts.dmPeerId || envelope.signer_id === opts.selfUserId);
  if (!signerAllowed || !opts.verifiedSignKeys?.length) return 'invalid';
  let sig: Uint8Array;
  try { sig = unb64(envelope.signature); } catch { return 'invalid'; }
  const body = payload(envelope.channel_id, envelope.key_version, recipient, envelope.wrapped_key);
  return opts.verifiedSignKeys.some((key) => {
    try { return sodium.crypto_sign_verify_detached(sig, body, key); } catch { return false; }
  }) ? 'valid' : 'invalid';
}
