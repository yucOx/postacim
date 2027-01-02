import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import { deriveKeys, newKdfSaltHex } from '../crypto/argon2';
import { generateMnemonic } from '../crypto/bip39';
import { deriveRecoveryKeys } from '../crypto/recovery';
import { b64, randomBytes } from '../crypto/bytes';
import { generateIdentity,generateDeviceId,generateSignIdentity,openIdentityBlob,sealIdentityBlob,unwrapMyKey,wrapKeyFor } from '../crypto/identity';
import { useAuthStore } from './authStore';

vi.mock('../api/client',async original=>({...await original<typeof import('../api/client')>(),api:vi.fn()}));
afterEach(()=>{ vi.unstubAllGlobals(); vi.resetAllMocks(); useAuthStore.setState(useAuthStore.getInitialState(),true); });

it('retries stale versions and seals the rotated recovery identity only under the new words',async()=>{
  const storage={removeItem:vi.fn(),length:0};
  vi.stubGlobal('localStorage',storage);
  vi.stubGlobal('sessionStorage',storage);
  const oldWords=await generateMnemonic();
  const words=await generateMnemonic();
  const recovery_salt=newKdfSaltHex();
  const kdf_salt=newKdfSaltHex();
  const old=await deriveRecoveryKeys(oldWords,recovery_salt);
  const identity=generateIdentity();
  const sign=generateSignIdentity();
  const user={id:crypto.randomUUID(),nick:'rotation',avatar_updated_at:null};
  const original=await deriveKeys(crypto.randomUUID(),kdf_salt);
  useAuthStore.setState({...identity,...sign,...original,user});
  const epoch=randomBytes(32);
  let reads=0;
  let writes=0;
  const password=crypto.randomUUID();
  vi.mocked(api).mockImplementation(async (path,options)=>{
    if (path.startsWith('/auth/kdf-params')) return {kdf_salt};
    if (path.startsWith('/auth/recovery-params')) return {recovery_salt};
    if (path==='/auth/recover/unlock') return {public_key:b64(identity.publicKey),recovery_blob:sealIdentityBlob(identity.privateKey,old.kek,sign.signPrivateKey,generateDeviceId())};
    if (path==='/auth/rotation-epochs') return {expected_versions:{dm:++reads},epochs:[{channel_id:'dm',key_version:reads,wrapped_key:wrapKeyFor(epoch,b64(identity.publicKey))}]};
    if (path!=='/auth/rotate-identity') throw new Error(path);
    if (++writes===1) throw new ApiError(409,'stale');
    const body=options!.body as Record<string,string>;
    const recovery=await deriveRecoveryKeys(words,body.new_recovery_salt);
    const pass=await deriveKeys(password,body.new_kdf_salt);
    const opened=openIdentityBlob(body.new_recovery_blob,recovery.kek);
    expect(opened).toEqual(openIdentityBlob(body.new_key_blob,pass.kek));
    expect(()=>openIdentityBlob(body.new_recovery_blob,pass.kek)).toThrow();
    expect(()=>openIdentityBlob(body.new_recovery_blob,old.kek)).toThrow();
    return {user:{...user,public_key:body.new_public_key,key_blob:body.new_key_blob}};
  });
  await useAuthStore.getState().rotateIdentity(oldWords,password,words);
  const fresh=useAuthStore.getState();
  expect(reads).toBe(2);
  expect(fresh.publicKey).not.toEqual(identity.publicKey);
  const body=vi.mocked(api).mock.calls.at(-1)![1]!.body as {epochs:{key_version:number;wrapped_key:string}[]};
  expect(body.epochs[0].key_version).toBe(2);
  expect(unwrapMyKey(body.epochs[0].wrapped_key,fresh.publicKey!,fresh.privateKey!)).toEqual(epoch);
});

it('stops recovery before finish on a historical identity',async()=>{
  const words=await generateMnemonic();
  const recovery_salt=newKdfSaltHex();
  const rec=await deriveRecoveryKeys(words,recovery_salt);
  vi.mocked(api).mockResolvedValueOnce({recovery_salt}).mockResolvedValueOnce({
    public_key:b64(generateIdentity().publicKey), recovery_blob:sealIdentityBlob(generateIdentity().privateKey,rec.kek)
  });
  await expect(useAuthStore.getState().recoverLogin('rotation',words,crypto.randomUUID())).rejects.toThrow('eski kimlik');
  expect(api).toHaveBeenCalledTimes(2);
});
