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

export function collect(candidates, { rounds, warmup, iterations }) {
  const samples = candidates.map(() => []);
  for (let r = 0; r < rounds + warmup; r++) {
    for (let i = 0; i < candidates.length; i++) {
      const index = (i + r) % candidates.length;
      const entry = sample(candidates[index].build, iterations);
      if (r >= warmup) samples[index].push(entry);
    }
  }
  return samples;
}
