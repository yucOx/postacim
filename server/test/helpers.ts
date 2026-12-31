// Ephemeral black-box server for integration suites: child process on a
// random port with a throwaway DB. Each test file calls startServer() once.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TestServer {
  baseUrl: string;
  /** throwaway DB dir — tests may open posta.db directly for row-level checks */
  dataDir: string;
  stop: () => Promise<void>;
}

const STRONG_SECRET = 'vitest-secret-0123456789abcdef-vitest-secret-98765';

export async function startServer(
  opts: { env?: Record<string, string>; onLog?: (line: string) => void } = {},
): Promise<TestServer> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgv-test-'));
  const proc = spawn(
    process.execPath,
    ['--import', 'tsx', path.resolve(__dirname, '../src/index.ts')],
    {
      env: {
        ...process.env,
        PORT: '0',
        DATA_DIR: dataDir,
        LIVEKIT_SECRET: STRONG_SECRET,
        LIVEKIT_API_KEY: 'testkey',
        REGISTER_RATE_PER_HOUR: '5000',
        ...opts.env,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let bootErr = '';
  proc.stderr!.on('data', (d) => {
    bootErr += d.toString();
    opts.onLog?.(d.toString());
  });
  proc.stdout!.on('data', (d) => {
    opts.onLog?.(d.toString());
  });
  // Let the OS bind a free port atomically, then wait for the child's listener.
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`server boot timeout: ${bootErr}`));
    }, 15000);
    function failed() {
      clearTimeout(timer);
      fs.rmSync(dataDir, { recursive: true, force: true });
      reject(new Error(`server died at boot: ${bootErr}`));
    }
    proc.once('exit', failed);
    proc.once('message', (message: { port: number }) => {
      clearTimeout(timer);
      proc.off('exit', failed);
      resolve(message.port);
    });
  });
  const baseUrl = `http://127.0.0.1:${port}/api`;
  return {
    baseUrl,
    dataDir,
    stop: () =>
      new Promise((resolve) => {
        proc.once('exit', () => {
          fs.rmSync(dataDir, { recursive: true, force: true });
          resolve();
        });
        proc.kill('SIGKILL');
      }),
  };
}

/** register a user with real client-side crypto; returns an api caller bound
 *  to a unique spoofed IP (rate-limit buckets are per-IP) */
export async function makeUser(baseUrl: string, nickPrefix: string) {
  const { b64 } = await import('../../web/src/crypto/bytes');
  const { deriveKeys, newKdfSaltHex } = await import('../../web/src/crypto/argon2');
  const { generateIdentity, generateSignIdentity, sealIdentityBlob } = await import('../../web/src/crypto/identity');
  const { sodiumReady } = await import('../../web/src/crypto/sodium');
  await sodiumReady;

  const nick = nickPrefix + Math.floor(Math.random() * 1e9).toString(36);
  const password = 'pw-' + nick;
  const salt = newKdfSaltHex();
  const { authMaterial, kek } = await deriveKeys(password, salt);
  const id = generateIdentity();
  const sign = generateSignIdentity();
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const r = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({
      nick,
      kdf_salt: salt,
      auth_material: b64(authMaterial),
      public_key: b64(id.publicKey),
      sign_public_key: b64(sign.signPublicKey),
      key_blob: sealIdentityBlob(id.privateKey, kek, sign.signPrivateKey),
    }),
  });
  if (r.status !== 201) throw new Error(`register ${nick}: ${r.status}`);
  const token = /pgv_session=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  if (!token) throw new Error('registration did not set a session cookie');
  const json = (await r.json()) as { user: { id: string; nick: string } };
  return {
    nick,
    password,
    salt,
    id,
    sign,
    ip,
    token,
    userId: json.user.id,
    call: (method: string, p: string, body?: unknown, xff?: string) =>
      fetch(baseUrl + p, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          cookie: `pgv_session=${token}`,
          'x-forwarded-for': xff ?? ip,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
  };
}

export type TestUser = Awaited<ReturnType<typeof makeUser>>;

/** K11: sunucu imzayı doğrulamaz (istemci doğrular), biçimine ve kimin adına
 *  olduğuna bakar. Gerçek imzalı akışlar client-flows.test.ts içinde. */
export const signedBy = <T extends object>(signer: TestUser, rows: T[]) =>
  rows.map((row) => ({ ...row, signer_id: signer.userId, signature: 'A'.repeat(86) + '==' }));

export async function authMaterialFor(u: TestUser): Promise<string> {
  const { deriveKeys } = await import('../../web/src/crypto/argon2');
  const { b64 } = await import('../../web/src/crypto/bytes');
  return b64((await deriveKeys(u.password, u.salt)).authMaterial);
}

// Consent membership: staff POST /members now creates a targeted invite; the
// target peeks and completes it (what a real client does over the WS prompt).
// Returns the final status — 204 joined, or the failing status for negative
// assertions (409 re-add, 403 non-staff, …).
export async function inviteJoin(
  staff: TestUser,
  target: TestUser,
  communityId: string,
  wrappedKeys: { channel_id: string; wrapped_key: string }[],
): Promise<number> {
  const inv = await staff.call('POST', `/communities/${communityId}/members`, {
    user_id: target.userId,
    wrapped_keys: wrappedKeys,
  });
  if (inv.status !== 201) return inv.status;
  const { code } = (await inv.json()) as { code: string };
  const peek = await target.call('GET', `/invites/${encodeURIComponent(code)}`);
  if (peek.status !== 200) return peek.status;
  const info = (await peek.json()) as {
    wrapped_keys: { channel_id: string; key_version: number; wrapped_key: string }[];
  };
  return (await target.call('POST', `/invites/${code}/complete`, { wrapped_keys: info.wrapped_keys })).status;
}
