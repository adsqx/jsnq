# Signal store adapter comparison

Build each checked-out store with its normal package build script. From this repository pass its
absolute or relative path to the comparison script, using one label per candidate:

```sh
node --conditions=browser --expose-gc bench/store-adapters.mjs \
  angular:angular=../angular-signal-store solid:solid=../solid-signal-store \
  solid:solid-snapshots=../solid-signal-store --solid-cow=solid-snapshots \
  react:react=../react-signal-store
```

By default the benchmark runs 4 warmups and 21 measured rounds, rotating execution order. Each round
uses fresh data and checks the same expected result through each store's public API. The scenarios
include deep scalar writes, wide array-index writes, mixed reads and writes, an equal-length splice
with observed rows, three-write batches, and retention of stable branch snapshots. On the in-place
Solid store, the retention workload explicitly clones to provide the same snapshot guarantee. The
reported p95 is over repeated per-operation round averages, not individual operation latency.
Heap measurements are post-GC retained deltas under Node, not browser memory totals.

Use `--quick` for five rounds or `--contracts-only` for correctness alone. To focus, provide
`--case=wide-splice-and-observed-fanout` (repeatable). For before/after, supply multiple checkouts
of the same framework with different labels. Avoid simultaneous CPU-heavy processes if comparing
small differences.
