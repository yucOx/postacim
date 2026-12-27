import { toHex } from './bytes';

/** Canonical server ledger entry hash. Keep byte layout identical to appendKeyLog. */
export async function keyLogEntryHash(
  prevHash: string,
  userId: string,
  publicKey: string,
  signPublicKey?: string | null,
): Promise<string> {
  const base = `${prevHash}\x00${userId}\x00${publicKey}`;
  const value = signPublicKey ? `${base}\x00${signPublicKey}` : base;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}
