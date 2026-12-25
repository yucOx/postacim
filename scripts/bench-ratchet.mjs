#!/usr/bin/env node

const M = 100;
const T_MS = 24 * 60 * 60 * 1000;
const RUNS = 30;
const MESSAGES = 1000;
let seed = 0x5eed1234;

function random() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 0x100000000;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function run(outOfOrderRate) {
  const sent = [];
  let now = 0;
  for (let i = 0; i < MESSAGES; i++) {
    now += random() < 0.001 ? T_MS + 1 : 1000 + Math.floor(random() * 119000);
    const delayed = random() < outOfOrderRate;
    const delay = delayed ? 1 + Math.floor(random() * 120) : 0;
    sent.push({ index: i, at: now, deliverAt: now + delay * 1000 });
  }
  const delivery = [...sent].sort((a, b) => a.deliverAt - b.deliverAt || a.index - b.index);
  const cache = [];
  const cached = new Set();
  let hits = 0;
  let delayedCount = 0;
  let overflow = 0;
  let ttlExpired = 0;
  for (const msg of delivery) {
    const live = cache.filter((entry) => msg.deliverAt - entry.at < T_MS);
    ttlExpired += cache.length - live.length;
    cache.length = 0;
    cache.push(...live);
    cached.clear();
    for (const entry of cache) cached.add(entry.index);
    if (msg.deliverAt > sent[msg.index].at) {
      delayedCount++;
      if (cached.has(msg.index)) hits++;
    }
    for (let i = Math.max(0, msg.index - M); i < msg.index; i++) {
      if (!cached.has(i)) {
        cache.push({ index: i, at: msg.deliverAt });
        cached.add(i);
      }
    }
    while (cache.length > M) {
      cache.shift();
      overflow++;
    }
  }
  return {
    hitRate: delayedCount ? hits / delayedCount : 0,
    overflow,
    ttlExpired,
    delayed: delayedCount,
  };
}

const timings = [];
const rows = [];
for (let rate = 0.01; rate <= 0.1001; rate += 0.01) {
  const samples = [];
  let hit = 0;
  let overflow = 0;
  let ttl = 0;
  let delayed = 0;
  for (let runNo = 0; runNo < RUNS; runNo++) {
    const start = process.hrtime.bigint();
    const result = run(rate);
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    timings.push(elapsed);
    samples.push(result.hitRate);
    hit += result.hitRate;
    overflow += result.overflow;
    ttl += result.ttlExpired;
    delayed += result.delayed;
  }
  rows.push({
    rate: `${Math.round(rate * 100)}%`,
    hit: `${(hit / RUNS * 100).toFixed(2)}%`,
    overflow: Math.round(overflow / RUNS),
    ttl: Math.round(ttl / RUNS),
    delayed: Math.round(delayed / RUNS),
    hitP95: `${(percentile(samples, 0.95) * 100).toFixed(2)}%`,
  });
}

console.log(`Ratchet benchmark: ${RUNS} runs × ${MESSAGES} messages, M=${M}, T=24h`);
console.table(rows);
console.log(`runtime p50=${percentile(timings, 0.50).toFixed(3)}ms p95=${percentile(timings, 0.95).toFixed(3)}ms`);
console.log('Decision: retain M=100 and T=24h. This harness measures bounded-cache behavior and does not justify changing protocol constants.');
