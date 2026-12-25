import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const canonicalCheckpointBody = ({ tree_size, root, timestamp, server }) =>
  JSON.stringify({ tree_size, root, timestamp, server });

export const signCheckpoint = (body, privateKeyPem) => crypto
  .sign(null, Buffer.from(canonicalCheckpointBody(body)), crypto.createPrivateKey(privateKeyPem))
  .toString('base64');

export const verifyCheckpoint = (checkpoint, publicKeyPem) => {
  const { ci_signature, ...body } = checkpoint;
  return typeof ci_signature === 'string' && crypto.verify(
    null,
    Buffer.from(canonicalCheckpointBody(body)),
    crypto.createPublicKey(publicKeyPem),
    Buffer.from(ci_signature, 'base64'),
  );
};

export const isCheckpointFresh = (checkpoint, now = Date.now(), maxAgeMs = 7 * 24 * 60 * 60 * 1000) =>
  Number.isInteger(checkpoint?.timestamp) && checkpoint.timestamp <= now && now - checkpoint.timestamp <= maxAgeMs;

const main = () => {
  const [headPath, outputPath] = process.argv.slice(2);
  const privateKeyPem = process.env.CHECKPOINT_SIGNING_KEY;
  const server = process.env.CHECKPOINT_SERVER ?? 'https://postacim.dev/api/keys/log/head';
  if (!headPath || !outputPath || !privateKeyPem) throw new Error('CHECKPOINT_SIGNING_KEY and input/output paths are required');
  const head = JSON.parse(fs.readFileSync(headPath, 'utf8'));
  const treeSize = Number(head.tree_size ?? head.count);
  const root = String(head.root ?? '');
  if (!Number.isInteger(treeSize) || treeSize < 1 || !/^[0-9a-f]{64}$/.test(root)) throw new Error('head lacks Merkle tree_size/root');
  const timestamp = Date.now();
  const body = { tree_size: treeSize, root, timestamp, server };
  const checkpoint = {
    head: head.head ?? null,
    count: treeSize,
    checked_at: timestamp,
    ...body,
    ci_signature: signCheckpoint(body, privateKeyPem),
  };
  const tempPath = path.join(path.dirname(outputPath), `.${path.basename(outputPath)}.${process.pid}.tmp`);
  fs.writeFileSync(tempPath, `${JSON.stringify(checkpoint, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tempPath, outputPath);
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
