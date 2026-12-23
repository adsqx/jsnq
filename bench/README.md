# Profiling the JSON engine and the signal stores

Run these commands from a checkout of JSNQ with Node 22.12+ or 24. Build each candidate with
`npm ci` in its own repository. Keep the projects in sibling directories for the store packages'
`bench:pipeline` shortcuts, or pass arbitrary paths here. Use the same Node build and an idle
machine for comparisons.

```sh
npm install
npm run --silent bench:pipeline -- --quick
npm run --silent bench:pipeline -- --stage=cache --stage=write-plan --profile
npm run --silent bench:pipeline -- solid:solid=../solid-signal-store --stage=notify --rows=512 --observers=64 --profile
```

The runner times the built JavaScript. Setup, checksum assertions and cleanup happen outside the
timed loop. Each round uses fresh stores. Candidate order rotates and warmup results are discarded.
Output includes raw samples, median and nearest-rank p95 of **round means** in ns/op, throughput,
runtime metadata, store commit and hashes of built code. A failing checksum stops the process.

Use `--profile` for a separate V8 sampling pass on the same operation. The first entry in
`profile.hotFunctions` has the most self samples. Frames include their generated file and line.
Look at the sample count before drawing conclusions. The report excludes Node internal modules
and can include the benchmark loop and garbage collection. Self time omits work in callees.
A stage measures a public operation or controlled workload. Timings overlap and cannot be summed
to attribute CPU time. No clocks, counters or inspector hooks enter a production bundle.

| Switch | Default | Meaning |
| --- | ---: | --- |
| `--iterations=N` | 2000 | Operations per round |
| `--rounds=N` | 21 | Measured rounds |
| `--warmup=N` | 4 | Warmup rounds, zero allowed |
| `--depth=N` | 4 | Object levels above the scalar leaf, up to 64 |
| `--rows=N` | 512 | Number of price records |
| `--writes=N` | 8 or fewer for smaller arrays | Increments per row batch, from 1 through the row count |
| `--require-jsnq=declared` or `--require-jsnq=SHA` | off | Verify every supplied store before starting |
| `--observers=N` | 64 | Watched rows, at most the row count |
| `--quick` | off | 200 iterations, 5 rounds, 2 warmups, 128 rows, 16 watchers |
| `--stage=NAME` | all | Repeat to keep several stages |
| `--jsonl` | off | One JSON record per stage and candidate, including metadata |
| `--engine` | auto | Include JSNQ stages when passing stores |
| `--compare` | off | Load optional reference libraries installed under bench/ |

## Verifying the JSNQ revision

The pipeline, store adapter and size runners accept the same revision check. For a comparison
across stores, run `npm ci` in each store and use the following command from the JSNQ checkout.

```sh
node --conditions=browser bench/pipeline.mjs --quick --require-jsnq=declared \
  --stage=batch-sparse --stage=batch-repeat --rows=1024 --writes=16 --observers=128 \
  angular:A=../angular-signal-store react:R=../react-signal-store solid:S=../solid-signal-store
```

- `declared` requires one common full Git SHA from `github.com/adsqx/jsnq` in the stores'
  `package.json`, `package-lock.json` and `node_modules/.package-lock.json`. npm can record the
  same Git URL using HTTPS or SSH. Both store entries must resolve to the direct install,
  whose package name and version are checked. Installed ESM builds must match across candidates.
  A single candidate has no independent build to compare against in this mode.
- For an independent build comparison, check out the pinned JSNQ commit, run `npm install`
  there and use `--require-jsnq="$(git rev-parse HEAD)"`. The 40-digit form also compares
  each installed build against that checkout's `dist/`. Both checks run before store imports,
  timings or bundling. Only the store candidates are checked, excluding optional references.
- Omit the flag for historical comparisons. Each report gives `jsnqDeclaredSha`, `jsnqLockedSha`
  and `jsnqResolvedSha` (the install lock) or `null` for missing or unrecognized sources.
  Successful checks report `jsnqVerifiedSha` and `jsnqVerification` (`declared` or `local-build`).
  `jsnqDistHash` is SHA-256
  over sorted relative paths and file contents for `.js` and `.mjs` files in the installed
  `dist/`. Use the digest to compare actual JavaScript across runs.

## Stages

| Group | Stages | Diagnostic question |
| --- | --- | --- |
| Paths | `split`, `plan`, `cache`, `read-plan` | How much does parsing, building from segments, looking up a hot plan or reading the leaf cost? |
| Mutation | `write-plan`, `write-result`, `cow-reuse`, `cow-snapshot` | How much work do mutation results and a new observed generation add? |
| Query | `clone`, `query`, `fast-mutation`, `pipeline` | What happens when scanning for the last row, changing one record with sharing or using an immutable full pipeline? |
| Store | `read`, `write`, `array-write` | Compare scalar reads, known-path writes and one indexed update. Angular uses public setValue including its RxJS behavior. |
| Proxy | `state`, `state-cached` | Compare navigation from the root with a retained parent handle. Older builds without state skip these stages. |
| Grouped work | `batch`, `live-query` | Two edits per batch, or a mutation followed by reading a JSNQ live selection |
| Row batches | `batch-sparse`, `batch-repeat` | Compare increments on evenly spaced rows with the same number of increments on row zero. |
| Notifications | `notify`, `notify-selector` | Update one row and read all observed results. Compare exact paths with React general selectors. |

Each row batch includes one commit followed by a read of every watched row, starting at row zero.
Both stages check every row's final price, the sum of observed values after all commits
(`checksum`) and one evaluation per changed projection per commit. Set `--writes` equal to
`--rows` to cover every row in `batch-sparse`.

The notification counters track evaluations of the benchmark projection after subscription.
`notify` uses React's path index when available, falling back to a general selector on older
builds. All watchers are read on every iteration to include lazy computations. These counters
do not measure component renders or DOM updates. Angular and Solid signals, frozen React snapshots
and in-place observable state offer different guarantees. Treat each comparison as a description
of the chosen workload. Only compare timings across candidates within a stage.

## Optional references and size checks

```sh
npm ci --prefix bench
npm run --silent bench:pipeline -- --compare --quick --stage=notify --jsonl \
  angular:A=../angular-signal-store react:R=../react-signal-store solid:S=../solid-signal-store \
  | jq -r '[.label, .medianNs, .p95Ns, .siblingEvaluations] | @tsv'
npm run --silent bench:size -- angular:A=../angular-signal-store react:R=../react-signal-store solid:S=../solid-signal-store
```

Reference workloads use NgRx SignalStore with patchState and computed projections, MobX with
runInAction and reaction, Zustand vanilla with subscriptions, and native Solid createStore with
memos. Only read, write, array-write and notify are shared with these libraries. The adapter
code is in `references.mjs`. The timing runner also works without jq by omitting the pipe.

Size checks bundle the public root, then the root with the optional JSNQ entry, as minified
production browser ESM targeting ES2022. Framework peers stay external. JSNQ and regular runtime
dependencies are included. A core import that pulls in the JSNQ pipeline fails the check.
The separate private bench package and all measurement files stay outside published tarballs.

## Signal store adapter comparison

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

## Chromium store measurements

Build each store first. The browser runner uses the same drivers, stage factories,
correctness checks, candidate rotation, sample collection and counters as the Node
runner. Only the private comparison fixture installs Playwright. From the JSNQ root:

```sh
npm ci --prefix bench
CHROMIUM_PATH=/path/to/chromium CPU_RATE=1 node bench/browser.mjs --quick --compare \
  --require-jsnq=declared react:react=../react-signal-store \
  angular:angular=../angular-signal-store solid:solid=../solid-signal-store
```

Set `CPU_RATE=4` for a deliberately slower foreground thread. The test runs
production bundles in a locally intercepted, isolated Chromium page. Package
self-imports resolve against built entries. Development aliases can accidentally
register an optional integration on another copy of the store, so both this
runner and the size check ignore local tsconfig mappings.

Use `--rows`, `--observers`, `--writes`, `--depth`, `--warmup`, `--rounds`,
`--iterations` and repeated `--stage` filters to isolate one workload. For the
strongest check, build JSNQ at the reviewed SHA and pass the full hash to
`--require-jsnq`. All candidates must match that revision. See
`siblingEvaluations` for unrelated projection calls and `changedEvaluations`
for work on observed paths. The numbers cover stores and projections only.
Browser layout, component render and physical device latency require separate
fixtures. Run `pipeline.mjs --profile` for sampled V8 call frames.
