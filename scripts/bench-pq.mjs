import { performance } from 'node:perf_hooks';

const iterations = Number(process.env.PQ_BENCH_ITERS ?? 100);
let kem;
try {
  kem = await import('@noble/post-quantum/ml-kem');
} catch {
  console.error('ML-KEM benchmark unavailable: install @noble/post-quantum first');
  process.exitCode = 2;
}
if (kem) {
  const samples = { keygen: [], encaps: [], decaps: [] };
  for (let i = 0; i < iterations; i++) {
    let t = performance.now();
    const pair = kem.ml_kem768.keygen();
    samples.keygen.push(performance.now() - t);
    t = performance.now();
    const box = kem.ml_kem768.encapsulate(pair.publicKey);
    samples.encaps.push(performance.now() - t);
    t = performance.now();
    kem.ml_kem768.decapsulate(box.cipherText, pair.secretKey);
    samples.decaps.push(performance.now() - t);
  }
  const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];
  for (const [name, values] of Object.entries(samples)) console.log(`${name}: p50=${percentile(values, 0.5).toFixed(3)}ms p95=${percentile(values, 0.95).toFixed(3)}ms n=${values.length}`);
}
