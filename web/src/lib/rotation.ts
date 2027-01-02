import { b64 } from '../crypto/bytes';

export interface Boundary { channel_id: string; user_id: string; sign_public_key: string; max_version: number }
const retired = new Set<string>();
export function retireSignKey(key:string) { retired.add(key); }
const ceilings = new Map<string, Map<string,number>>();
export function installBoundaries(rows: Boundary[]) {
  ceilings.clear();
  for (const r of rows) {
    const versions = ceilings.get(r.sign_public_key) ?? new Map<string,number>();
    versions.set(r.channel_id,r.max_version);
    ceilings.set(r.sign_public_key,versions);
  }
}
export function epochSignKeys(keys: Uint8Array[] | null, channel: string, version: number) {
  return keys?.filter(key => {
    const encoded=b64(key);
    const versions = ceilings.get(encoded);
    return versions ? version <= (versions.get(channel) ?? -1) : !retired.has(encoded);
  }) ?? null;
}

export interface PastIdentity { publicKey:string; signKey:string|null; versions:Record<string,number> }
const history = new Map<string,PastIdentity[]>();
export const rememberHistory = (current:string, past:PastIdentity[]) => history.set(current,past);
export const identityHistory = (current:string) => history.get(current) ?? [];
export const knownIdentity = (current:string, row:{public_key:string; sign_public_key?:string|null}) =>
  identityHistory(current).some(p=>p.publicKey===row.public_key && (!row.sign_public_key || p.signKey===row.sign_public_key));
