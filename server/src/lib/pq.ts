const PQ_CIPHERTEXT_BYTES = 1088;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Opaque ML-KEM ciphertext map. Server validates shape only, never decapsulates. */
export function validPqCiphertexts(value: unknown, deviceIds?: Set<string>): value is Record<string, string> {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 64) return false;
  return entries.every(([deviceId, ciphertext]) => {
    if (!deviceId || deviceId.length > 128 || (deviceIds && !deviceIds.has(deviceId))) return false;
    if (typeof ciphertext !== 'string' || !B64_RE.test(ciphertext)) return false;
    try { return Buffer.from(ciphertext, 'base64').length === PQ_CIPHERTEXT_BYTES; } catch { return false; }
  });
}

/** Keep the PQ map only when it covers EVERY non-revoked device of the
 *  wrapped users. A partial map would lock PQ-less devices out of the new
 *  epoch, so a partial submission is stripped and the rekey falls back to
 *  the DH-only derivation. Server never decapsulates. */
export function coveredPqMap(map: unknown, allDeviceIds: Set<string>): Record<string, string> | undefined {
  if (!validPqCiphertexts(map, allDeviceIds)) return undefined;
  const m = map as Record<string, string>;
  for (const id of allDeviceIds) if (!(id in m)) return undefined;
  return m;
}
