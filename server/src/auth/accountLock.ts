import argon2 from 'argon2';
import { db } from '../db.js';

export const PIN_REGEX = /^\d{6,8}$/;
const MAX_ATTEMPTS = 5;
const BASE_COOLDOWN_MS = 30_000;

type LockRow = { pin_verifier: string; pin_attempts: number; pin_locked_until: number | null };

export type PinCheck =
  | { ok: true; configured: true }
  | { ok: false; configured: boolean; locked: boolean };

export function getLock(userId: string): LockRow | undefined {
  return db.prepare('SELECT pin_verifier, pin_attempts, pin_locked_until FROM account_locks WHERE user_id = ?').get(userId) as LockRow | undefined;
}

export async function verifyAccountPin(userId: string, pin: unknown): Promise<PinCheck> {
  const row = getLock(userId);
  if (!row) return { ok: false, configured: false, locked: false };
  const now = Date.now();
  let attemptsSoFar = row.pin_attempts;
  if (row.pin_locked_until !== null && row.pin_locked_until > now) {
    return { ok: false, configured: true, locked: true };
  }
  if (row.pin_locked_until !== null && row.pin_locked_until <= now) {
    db.prepare('UPDATE account_locks SET pin_attempts = 0, pin_locked_until = NULL WHERE user_id = ?').run(userId);
    attemptsSoFar = 0;
  }
  const valid = typeof pin === 'string' && await argon2.verify(row.pin_verifier, pin).catch(() => false);
  if (valid) {
    db.prepare('UPDATE account_locks SET pin_attempts = 0, pin_locked_until = NULL WHERE user_id = ?').run(userId);
    return { ok: true, configured: true };
  }
  const attempts = attemptsSoFar + 1;
  const lockedUntil = attempts >= MAX_ATTEMPTS
    ? now + BASE_COOLDOWN_MS * 2 ** Math.min(attempts - MAX_ATTEMPTS, 5)
    : null;
  db.prepare('UPDATE account_locks SET pin_attempts = ?, pin_locked_until = ? WHERE user_id = ?').run(attempts, lockedUntil, userId);
  return { ok: false, configured: true, locked: lockedUntil !== null };
}

export async function setAccountPin(userId: string, pin: string): Promise<void> {
  const verifier = await argon2.hash(pin, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  db.prepare(
    `INSERT INTO account_locks(user_id, pin_verifier, pin_attempts, pin_locked_until)
     VALUES (?, ?, 0, NULL)
     ON CONFLICT(user_id) DO UPDATE SET pin_verifier = excluded.pin_verifier, pin_attempts = 0, pin_locked_until = NULL`,
  ).run(userId, verifier);
}

export function clearAccountPin(userId: string): void {
  db.prepare('DELETE FROM account_locks WHERE user_id = ?').run(userId);
}
