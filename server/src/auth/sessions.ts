import crypto from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';
import { hub } from '../ws/hub.js';

export interface SessionUser {
  id: string;
  nick: string;
  device_id: string | null;
  /** ms epoch — surfaced to the request hook so it can roll the session forward */
  expires_at: number;
}

/** name of the httpOnly session cookie set on login */
export const SESSION_COOKIE = 'pgv_session';

export const sha256 = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

export function issueSession(userId: string, deviceId: string | null = null): string {
  const token = crypto.randomBytes(48).toString('base64url');
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions(token_hash, user_id, device_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, deviceId, now + config.sessionTtlDays * 86_400_000, now);
  const label = deviceId
    ? ((db.prepare('SELECT name FROM users_devices WHERE id = ? AND user_id = ?').get(deviceId, userId) as { name?: string } | undefined)?.name || deviceId.slice(0, 8))
    : 'primary';
  // Existing sockets belong to other live sessions. New socket is not registered yet.
  hub.sendToUser(userId, { type: 'session:new', label, time: now });
  return token;
}

export function verifySession(token: string): SessionUser | null {
  const hash = sha256(token);
  const row = db
    .prepare(
      `SELECT s.expires_at, s.device_id, s.revoked_at, d.id AS device_row_id, d.revoked_at AS device_revoked_at, u.id, u.nick
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN users_devices d ON d.id = s.device_id
       WHERE s.token_hash = ?`,
    )
    .get(hash) as {
      expires_at: number;
      device_id: string | null;
      revoked_at: number | null;
      device_row_id: string | null;
      device_revoked_at: number | null;
      id: string;
      nick: string;
    } | undefined;
  if (!row) return null;
  if (row.revoked_at || (row.device_id && (!row.device_row_id || row.device_revoked_at !== null))) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  return { id: row.id, nick: row.nick, device_id: row.device_id ?? null, expires_at: row.expires_at };
}

export function revokeSession(token: string): void {
  const hash = sha256(token);
  const row = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(hash) as { user_id: string } | undefined;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
  if (row) hub.closeUserSession(row.user_id, hash, 'session revoked');
}

/** kill every session of a user — used after a password change so a stolen
 *  token cannot outlive the credential rotation */
export function revokeAllSessions(userId: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  hub.closeUserSessions(userId, 'session revoked');
}

export function revokeDeviceSessions(userId: string, deviceId: string): void {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL').run(Date.now(), userId, deviceId);
}

/** rolling refresh — called from the onRequest hook with the values
 *  verifySession already loaded: only when less than half the TTL remains is
 *  the row extended to now + TTL (one indexed UPDATE). Young sessions skip the
 *  write entirely, so per-request SQLite load stays at zero extra statements.
 *  Result: active users never see their session expire; abandoned ones do. */
export function touchSession(tokenHash: string, expiresAt: number): void {
  const ttlMs = config.sessionTtlDays * 86_400_000;
  if (expiresAt - Date.now() >= ttlMs / 2) return;
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
    Date.now() + ttlMs,
    tokenHash,
  );
}

/** janitor: expired rows are only deleted on use otherwise — without this the
 *  table grows forever for abandoned tokens */
export function pruneSessions(): void {
  const rows = db.prepare('SELECT user_id, token_hash FROM sessions WHERE expires_at < ?').all(Date.now()) as { user_id: string; token_hash: string }[];
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  for (const row of rows) hub.closeUserSession(row.user_id, row.token_hash, 'session expired');
}
