import { cancelPendingLinks } from './devices.js';
import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { db } from '../db.js';
import { appendKeyLog } from './keys.js';
import { clearAccountPin } from '../auth/accountLock.js';
import { issueSession, revokeAllSessions } from '../auth/sessions.js';
import { hub } from '../ws/hub.js';

const tables = ['wrapped_channel_keys', 'dm_keys', 'gdm_keys'] as const;
interface Epoch { channel_id: string; key_version: number; wrapped_key: string; signature: string }
interface Rotation {
  recovery_auth_material: string;
  new_device_id?:string;
  new_public_key: string;
  new_sign_public_key: string;
  new_kdf_salt: string;
  new_auth_material: string;
  new_key_blob: string;
  new_recovery_salt: string;
  new_recovery_verifier: string;
  new_recovery_blob: string;
  expected_versions: Record<string, number>;
  epochs: Epoch[];
}

export function activateRecovery(nick: string): void {
  db.prepare(`UPDATE users SET recovery_salt=pending_recovery_salt, recovery_blob=pending_recovery_blob,
    recovery_verifier=pending_recovery_verifier, pending_recovery_ready_at=NULL,
    pending_recovery_salt=NULL,pending_recovery_blob=NULL,pending_recovery_verifier=NULL
    WHERE nick=? AND pending_recovery_ready_at<=?`).run(nick, Date.now());
}

export function rotationSnapshot(id: string) {
  const versions = db.prepare(`SELECT c.id,key_version FROM channels c JOIN members m ON m.community_id=c.community_id WHERE m.user_id=?
    UNION ALL SELECT id,key_version FROM dm_channels WHERE user_a=? OR user_b=?
    UNION ALL SELECT g.id,key_version FROM gdm_channels g JOIN gdm_members m ON m.channel_id=g.id WHERE m.user_id=?`)
    .all(id,id,id,id) as {id:string; key_version:number}[];
  const epochs = tables.flatMap(table => (db.prepare(`SELECT channel_id,key_version,wrapped_key FROM ${table} WHERE user_id=?`)
    .all(id) as Epoch[]).map(row => ({...row,table})));
  return {expected_versions:Object.fromEntries(versions.map(v=>[v.id,v.key_version])),epochs};
}

const valid = (s:string, bytes:number) => typeof s==='string' && Buffer.from(s,'base64').length===bytes && Buffer.from(s,'base64').toString('base64')===s;
const index = (e:Epoch) => JSON.stringify([e.channel_id,e.key_version]);

export async function rotate(id:string, body:Rotation) {
  if (!body || (body.new_device_id!==undefined && !valid(body.new_device_id,16)) || ![body.recovery_auth_material,body.new_public_key,body.new_sign_public_key,body.new_auth_material,body.new_recovery_verifier].every(s=>valid(s,32))
    || ![body.new_kdf_salt,body.new_recovery_salt].every(s=>typeof s==='string' && /^[a-f0-9]{32}$/.test(s))
    || ![body.new_key_blob,body.new_recovery_blob].every(s=>typeof s==='string' && s.length>=204 && s.length<=65536 && Buffer.from(s,'base64').toString('base64')===s)
    || !body.expected_versions || typeof body.expected_versions!=='object' || Array.isArray(body.expected_versions)
    || !Array.isArray(body.epochs) || body.epochs.some(e=>!e || !valid(e.wrapped_key,80) || !valid(e.signature,64))) return 400;
  const user=db.prepare('SELECT * FROM users WHERE id=?').get(id) as {
    recovery_verifier:string; public_key:string; sign_public_key:string|null; rotated_at:number|null; verifier:string; nick:string
  };
  if (!user?.recovery_verifier || !await argon2.verify(user.recovery_verifier,body.recovery_auth_material).catch(()=>false)) return 403;
  if (user.rotated_at && Date.now()-user.rotated_at<86400000) return 429;
  if (body.new_public_key===user.public_key || body.new_sign_public_key===user.sign_public_key) return 400;
  const verifier=await argon2.hash(body.new_auth_material);
  const recovery=await argon2.hash(body.new_recovery_verifier);
  const result=db.transaction(()=>{
    if (!db.prepare('SELECT 1 FROM users WHERE id=? AND verifier=? AND recovery_verifier=? AND public_key=? AND (pending_recovery_ready_at IS NULL OR pending_recovery_ready_at>?)')
      .get(id,user.verifier,user.recovery_verifier,user.public_key,Date.now())) return 403;
    const {epochs,expected_versions}=rotationSnapshot(id);
    if (Object.keys(expected_versions).length!==Object.keys(body.expected_versions).length ||
      Object.entries(expected_versions).some(([k,v])=>body.expected_versions[k]!==v)) return 409;
    const rows=new Map(body.epochs.map(e=>[index(e),e]));
    if (rows.size!==epochs.length || rows.size!==body.epochs.length || epochs.some(e=>!rows.has(index(e)))) return 400;
    for (const e of epochs) {
      const row=rows.get(index(e))!;
      db.prepare(`UPDATE ${e.table} SET wrapped_key=?,signature=?,signer_id=? WHERE channel_id=? AND user_id=? AND key_version=?`)
        .run(row.wrapped_key,row.signature,id,e.channel_id,id,e.key_version);
    }
    const now=Date.now();
    db.prepare(`UPDATE users SET public_key=?,sign_public_key=?,kdf_salt=?,verifier=?,key_blob=?,recovery_salt=?,recovery_verifier=?,recovery_blob=?,rotated_at=?,
      pending_recovery_ready_at=NULL,pending_recovery_blob=NULL,pending_recovery_salt=NULL,pending_recovery_verifier=NULL WHERE id=?`)
      .run(body.new_public_key,body.new_sign_public_key,body.new_kdf_salt,verifier,body.new_key_blob,body.new_recovery_salt,recovery,body.new_recovery_blob,now,id);
    appendKeyLog(id,body.new_public_key,body.new_sign_public_key,now);
    for (const [channel,version] of Object.entries(expected_versions)) {
      db.prepare(`INSERT OR IGNORE INTO key_rotation_epochs SELECT ?,user_id,sign_public_key,? FROM key_log
        WHERE user_id=? AND sign_public_key IS NOT NULL AND sign_public_key<>?`).run(channel,version,id,body.new_sign_public_key);
    }
    db.prepare('DELETE FROM invites WHERE created_by=? OR target_user_id=?').run(id,id);
    db.prepare('DELETE FROM qr_link_invites WHERE user_id=?').run(id);
    revokeAllSessions(id);
    db.prepare('DELETE FROM users_devices WHERE user_id=?').run(id);
    db.prepare(`INSERT INTO users_devices(id,user_id,name,x25519_public_key,ed25519_public_key,is_primary,linked_at)
      VALUES (?,?,?,?,?,1,?)`).run(body.new_device_id ?? randomUUID(),id,user.nick,body.new_public_key,body.new_sign_public_key,now);
    clearAccountPin(id);
    db.prepare('UPDATE channels SET needs_rekey=1 WHERE community_id IN (SELECT community_id FROM members WHERE user_id=?)').run(id);
    db.prepare(`INSERT OR REPLACE INTO gdm_rotation_pending(channel_id,key_version,departed_user_id)
      SELECT id,key_version,? FROM gdm_channels WHERE id IN (SELECT channel_id FROM gdm_members WHERE user_id=?)`).run(id,id);
    db.prepare('INSERT OR REPLACE INTO dm_rotation_pending SELECT id,key_version,? FROM dm_channels WHERE user_a=? OR user_b=?').run(id,id,id);
    return {token:issueSession(id),user:{id,nick:user.nick,public_key:body.new_public_key,key_blob:body.new_key_blob}};
  })();
  if (typeof result!=='number') {
    cancelPendingLinks(id);
    const peers=db.prepare(`SELECT user_id FROM members WHERE community_id IN (SELECT community_id FROM members WHERE user_id=?)
      UNION SELECT user_id FROM gdm_members WHERE channel_id IN (SELECT channel_id FROM gdm_members WHERE user_id=?)
      UNION SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END FROM dm_channels WHERE user_a=? OR user_b=?`).all(id,id,id,id,id) as {user_id:string}[];
    hub.sendToUsers(peers.map(p=>p.user_id),{type:'identity:rotated',user_id:id});
  }
  return result;
}
