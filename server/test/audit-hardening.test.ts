import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

describe('server audit hardening', () => {
  it('requires recovery proof and rejects linked-device sessions', () => {
    const source = read('server/src/routes/auth.ts');
    expect(source).toContain('req.sessionDeviceId');
    expect(source).toContain('current_auth_material');
    expect(source).toContain('sendToOtherSessions');
  });

  it('stores and consumes invite join proofs', () => {
    const source = read('server/src/routes/invites.ts');
    expect(source).toContain('invite_join_proofs');
    expect(source).toContain('join_proof');
    expect(source).toContain('DELETE FROM invite_join_proofs');
  });

  it('keys invalid credentials by IP and valid sessions by user', () => {
    const source = read('server/src/index.ts');
    expect(source).toContain("if (user) return 'u:' + user.id");
    expect(source).toContain('return clientIp(req)');
  });

  it('deploy keeps CF trust out of .env and nginx owns attribution', () => {
    expect(read('scripts/deploy.sh')).not.toContain('PGV_TRUST_CF_IP=1');
    const nginx = read('deploy/nginx-postacim.conf');
    expect(nginx).toContain('real_ip_header CF-Connecting-IP');
    expect(nginx).toContain('set_real_ip_from 2400:cb00::/32');
  });

  it('bounds expiry attachment deletes and protects startup cleanup', () => {
    expect(read('server/src/lib/expire.ts')).toContain('start += 500');
    expect(read('server/src/index.ts')).toContain('safeCleanup');
  });

  it('closes revoked sessions and sweeps stale sockets', () => {
    const sessions = read('server/src/auth/sessions.ts');
    const hub = read('server/src/ws/hub.ts');
    expect(sessions).toContain('closeUserSessions');
    expect(hub).toContain("ws.close(4003, 'session revoked')");
    expect(hub).toContain('SELECT 1 FROM sessions');
  });
});
