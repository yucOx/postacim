import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isCheckpointFresh, signCheckpoint, verifyCheckpoint } from '../../scripts/sign-keylog-checkpoint.mjs';

describe('checkpoint Ed25519 signing', () => {
  const body = { tree_size: 4, root: 'a'.repeat(64), timestamp: 1700000000000, server: 'https://postacim.dev/api/keys/log/head' };

  it('verifies a locally generated signature and rejects tampering', () => {
    const pair = crypto.generateKeyPairSync('ed25519');
    const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
    const checkpoint = { ...body, ci_signature: signCheckpoint(body, privatePem) };
    expect(verifyCheckpoint(checkpoint, publicPem)).toBe(true);
    expect(verifyCheckpoint({ ...checkpoint, root: 'b'.repeat(64) }, publicPem)).toBe(false);
  });

  it('rejects stale timestamps', () => {
    expect(isCheckpointFresh(body, body.timestamp + 7 * 24 * 60 * 60 * 1000 + 1)).toBe(false);
    expect(isCheckpointFresh(body, body.timestamp + 60_000)).toBe(true);
  });
});
