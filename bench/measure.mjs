import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { performance } from 'node:perf_hooks';

export function options(args) {
  const values = {};
  const filters = new Set();
  const defaults = args.includes('--quick')
    ? { rounds: 5, warmup: 2, iterations: 200, rows: 128, observers: 16, depth: 4 }
    : { rounds: 21, warmup: 4, iterations: 2000, rows: 512, observers: 64, depth: 4 };
  defaults.writes = 8;
  for (const arg of args) {
    if (
      !arg.startsWith('--') ||
      arg.startsWith('--solid-cow=') ||
      arg.startsWith('--require-jsnq=') ||
      ['--compare', '--quick', '--profile', '--jsonl', '--engine'].includes(arg)
    )
      continue;
    const [key, value, ...rest] = arg.slice(2).split('=');
    if (key === 'stage' && value && !rest.length) {
      filters.add(value);
      continue;
    }
    assert(Object.hasOwn(defaults, key) && !rest.length && /^\d+$/.test(value), 'Invalid parameter ' + arg);
    const n = Number(value);
    assert(Number.isSafeInteger(n) && (key === 'warmup' ? n >= 0 : n > 0), 'Out of range ' + arg);
    values[key] = n;
  }
  const config = { ...defaults, ...values };
  if (values.writes === undefined) config.writes = Math.min(config.rows, config.writes);
  assert(config.writes <= config.rows, 'writes must be <= rows');
  assert(config.observers <= config.rows, 'observers must be <= rows');
  assert(config.depth <= 64, 'depth must be <= 64');
  return { config, filters, profile: args.includes('--profile'), jsonl: args.includes('--jsonl') };
}

// Time an entire loop. The checksum, setup, disposal and reporting are outside the timed interval.
function sample(build, n) {
  const trial = build();
  try {
    const start = performance.now();
    const result = trial.run(n);
    const ns = ((performance.now() - start) * 1e6) / n;
    return { ns, ...trial.verify(result, n) };
  } finally {
    trial.dispose?.();
  }
}

function summarize(samples) {
  const sorted = samples.map((s) => s.ns).sort((a, b) => a - b);
  const medianNs = sorted[Math.ceil(sorted.length * 0.5) - 1];
  const p95Ns = sorted[Math.ceil(sorted.length * 0.95) - 1];
  const { ns, ...counters } = samples[0];
  for (const { ns, ...next } of samples) assert.deepEqual(next, counters, 'counter drift');
  return { medianNs, p95Ns, opsPerSecond: 1e9 / medianNs, ...counters, samplesNs: samples.map((s) => s.ns) };
}

// Sampling is a separate pass. This keeps profiler overhead out of the comparable timings.
async function hotFunctions(build, n) {
  const session = new Session();
  session.connect();
  const trial = build();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 100 });
    await session.post('Profiler.start');
    const result = trial.run(n);
    const { profile } = await session.post('Profiler.stop');
    trial.verify(result, n);
    const hits = new Map();
    for (const { callFrame: frame, hitCount } of profile.nodes) {
      if (!hitCount || frame.url.startsWith('node:')) continue;
      const file = frame.url.split('/').slice(-3).join('/');
      const key = (frame.functionName || '<anonymous>') + ' ' + file + ':' + (frame.lineNumber + 1);
      hits.set(key, (hits.get(key) ?? 0) + hitCount);
    }
    const total = [...hits.values()].reduce((a, b) => a + b, 0);
    return {
      iterations: n,
      samples: total,
      hotFunctions: [...hits]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([frame, count]) => ({ frame, count, selfPercent: (100 * count) / total })),
    };
  } finally {
    session.disconnect();
    trial.dispose?.();
  }
}

export async function measure(stages, { config, filters, profile }) {
  for (const name of filters) assert(stages.has(name), 'Unknown or unavailable stage ' + name);
  const { rounds, warmup, iterations } = config;
  const results = [];
  for (const [stage, candidates] of stages) {
    if (filters.size && !filters.has(stage)) continue;
    const samples = candidates.map(() => []);
    for (let r = 0; r < rounds + warmup; r++) {
      for (let i = 0; i < candidates.length; i++) {
        const index = (i + r) % candidates.length;
        const entry = sample(candidates[index].build, iterations);
        if (r >= warmup) samples[index].push(entry);
      }
    }
    for (const [i, { label, build }] of candidates.entries()) {
      const row = { stage, label, ...summarize(samples[i]) };
      if (profile) {
        // Aim for ~100 ms of CPU data even for a short timing run.
        const count = Math.max(iterations, Math.min(5_000_000, Math.ceil(1e8 / row.medianNs)));
        row.profile = await hotFunctions(build, count);
      }
      results.push(row);
    }
  }
  return results;
}
