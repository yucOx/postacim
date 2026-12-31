// K11 — sarılı anahtar girdilerinin ortak sunucu denetimleri. Sunucu imzayı
// doğrulayamaz (doğrulayan istemcidir); yalnız kimin adına yazıldığını sınırlar
// ve imzayı kaybetmeden saklar/iletir.
export interface SignerFields {
  signer_id?: string | null;
  signature?: string | null;
}

const SIG_RE = /^[A-Za-z0-9+/]{86}==$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** imza ya hiç yok (eski istemci) ya da isteği yapanın kendi kimliğiyle */
export const signerOk = (w: SignerFields, me: string): boolean =>
  w.signer_id == null && w.signature == null
    ? true
    : w.signer_id === me && typeof w.signature === 'string' && SIG_RE.test(w.signature);

/**
 * İmza sohbet kimliğini de kapsar, bu yüzden kimliği istemci üretir.
 * undefined → istemci göndermedi (eski sürüm), null → biçim bozuk.
 */
export function clientChannelId(value: unknown, prefix = ''): string | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' && value.startsWith(prefix) && UUID_RE.test(value.slice(prefix.length))
    ? value
    : null;
}
