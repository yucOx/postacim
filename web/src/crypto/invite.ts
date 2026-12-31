import { sodium } from './sodium';
import { b64, unb64 } from './bytes';

const b64url = (u8: Uint8Array): string =>
  b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string): Uint8Array => {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  return unb64(t);
};

/**
 * Open invite: link carries the ephemeral private half (fragment — never sent to
 * server). `?k=` davet edenin imza anahtarıdır: katılan, sunucunun verdiği kanal
 * anahtarlarını sunucuya sormadan bununla doğrular. Eski istemciler `?` sonrasını
 * okumaz, link onlarda da çalışır.
 */
export function buildInviteLink(code: string, ephPriv?: Uint8Array, signPub?: Uint8Array): string {
  const base = `${location.origin}${location.pathname}#/davet/${code}`;
  return (ephPriv ? `${base}/${b64url(ephPriv)}` : base) + (signPub ? `?k=${b64url(signPub)}` : '');
}

/** Açık davette alıcı henüz belli değildir; imza linkteki geçici anahtara bağlanır. */
export const openInviteRecipient = (ephPub: Uint8Array): string => `invite:${b64(ephPub)}`;
export const ephemeralPublicKey = (ephPriv: Uint8Array): Uint8Array => sodium.crypto_scalarmult_base(ephPriv);

export interface ParsedInvite {
  code: string;
  ephPriv: Uint8Array | null;
  /** davet edenin imza anahtarı; eski linklerde yok */
  signPub: Uint8Array | null;
}

export function parseInviteLink(link: string): ParsedInvite | null {
  const m = link
    .trim()
    .match(/#\/davet\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+))?(?:\?k=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-]))?/);
  if (!m) return null;
  return { code: m[1]!, ephPriv: m[2] ? unb64url(m[2]) : null, signPub: m[3] ? unb64url(m[3]) : null };
}

/** Sealed boxes were sealed to the ephemeral pub; derive pub from priv to open. */
export function unsealWithEphemeral(sealedKeyB64: string, ephPriv: Uint8Array): Uint8Array {
  const ephPub = sodium.crypto_scalarmult_base(ephPriv);
  return sodium.crypto_box_seal_open(unb64(sealedKeyB64), ephPub, ephPriv);
}
