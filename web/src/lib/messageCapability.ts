import { b64, randomBytes } from '../crypto/bytes';

const STORAGE_KEY = 'postacim.message-capabilities.v1';

function read(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch { return {}; }
}

function write(value: Record<string, string>): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch { /* bearer is unavailable, server rejects */ }
}

export function createMessageCapability(clientId: string): string {
  const token = b64(randomBytes(32));
  const all = read();
  all[clientId] = token;
  write(all);
  return token;
}

export function getMessageCapability(clientId: string | null | undefined): string | null {
  if (!clientId) return null;
  return read()[clientId] ?? null;
}

export function forgetMessageCapability(clientId: string | null | undefined): void {
  if (!clientId) return;
  const all = read();
  delete all[clientId];
  write(all);
}
