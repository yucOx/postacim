#!/usr/bin/env node
// Run with: npx tsx tools/kt-bootstrap-diagnose.mjs --cookie 'session=...'
// Cookie is obtained after normal login. No credentials are written to disk.
const base = process.env.POSTACIM_URL ?? 'https://postacim.dev';
const cookieArg = process.argv.indexOf('--cookie');
const cookie = cookieArg >= 0 ? process.argv[cookieArg + 1] : process.env.POSTACIM_COOKIE;
if (!cookie) throw new Error('pass --cookie or POSTACIM_COOKIE after logging in with the target account');
const { merkleRoot, verifyInclusion } = await import('../web/src/crypto/keyTransparency.ts');
const get = async (path) => {
  const response = await fetch(`${base}/api${path}`, { headers: { cookie, 'cache-control': 'no-store' } });
  const body = await response.text();
  let value; try { value = JSON.parse(body); } catch { value = body; }
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${body.slice(0, 300)}`);
  return value;
};
const mark = (name, value) => console.log(`${value ? 'PASS' : 'FAIL'} ${name}`);
const head = await get('/keys/log/head');
mark('head schema', Number.isInteger(head.tree_size) && typeof head.root === 'string');
const entries = [];
let after = 0;
for (;;) {
  const page = await get(`/keys/log?after=${after}&limit=500`);
  entries.push(...page.entries);
  if (!page.entries.length || page.entries.length < 500) break;
  after = page.entries.at(-1).id;
}
mark('log tree size equals fetched rows', entries.length === head.tree_size);
mark('log ids contiguous', entries.every((e, i) => e.id === i + 1));
const calculated = await merkleRoot(entries.map((e) => e.entry_hash));
mark('Merkle root matches head', calculated === head.root);
const bootstrap = await get('/bootstrap');
const keys = bootstrap.public_keys ?? {};
for (const [userId, publicKey] of Object.entries(keys)) {
  const entry = [...entries].reverse().find((e) => e.user_id === userId && e.public_key === publicKey);
  if (!entry) { console.log(`FAIL user ${userId}: bootstrap key absent from key_log`); continue; }
  try {
    const proof = await get(`/keys/log/proof/inclusion?index=${entry.id - 1}&tree_size=${head.tree_size}`);
    const ok = proof.index === entry.id - 1 && proof.tree_size === head.tree_size && proof.leaf === entry.entry_hash && proof.root === head.root && await verifyInclusion(entry.entry_hash, entry.id - 1, head.tree_size, proof.proof, head.root);
    mark(`inclusion ${userId}`, ok);
  } catch (error) { console.log(`FAIL inclusion ${userId}: ${error.message}`); }
}
