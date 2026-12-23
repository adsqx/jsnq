/**
 * Regressions for fixed engine bugs: objects created by an action are not re-matched, deep merge
 * skips forbidden keys, codegen honours registerOperator overrides, first() on an immutable
 * pipeline updates `.data`, and the flat fast paths agree with the general traversal.
 * Run: bun test/jsnq-regressions.test.ts
 */
import {
  JsnqPipeline, where, update, mergeUpdate, registerOperator, tryFastPipelineMutation, tryFastMutation, tryFastStructuralMutation,
  collectPipelineIntent, isDeepSugarAction, applyDeepSugarPatch, insert, deleteElement, deleteKey,
} from '../src/synced';
import { dfsIterator, scanJsonMatches, type TraverseFrame } from '../src/synced/core/utils';

let failures = 0;
const ok = (cond: unknown, msg: string): void => {
  if (!cond) { failures++; console.error(`❌ ${msg}`); } else { console.log(`✅ ${msg}`); }
};
const J = (v: unknown) => JSON.stringify(v);
const run = (data: any, ...ops: any[]) => {
  const p = new JsnqPipeline(data).pipe(...ops);
  return { results: p.all().map((n) => n.data), data: p.data };
};

// 1. Objects created by an action are not visited by the same traversal.
{
  const r = run({}, update('a.b', 1));
  ok(J(r.data) === '{"a":{"b":1}}', 'update without where does not nest into the object it created');
  const t = run({ items: [{ a: 1 }] }, where('a', '==', 1), update('child', { a: 1 }));
  ok(J(t.data) === '{"items":[{"a":1,"child":{"a":1}}]}' && t.results.length === 1, 'a created value matching the criteria is not re-matched');
  const m = run({ items: [{ a: 1, meta: {} }] }, where('a', '==', 1), mergeUpdate('meta', { sub: { a: 1 } }, { deep: true }));
  ok(m.results.length === 1 && J(m.data) === '{"items":[{"a":1,"meta":{"sub":{"a":1}}}]}', 'children added by a merge are not re-matched');
  const kept = run({ x: { a: 1 }, y: { z: { a: 1 } } }, where('a', '==', 1), update('n', 1));
  ok(kept.results.length === 2 && J(kept.data) === '{"x":{"a":1,"n":1},"y":{"z":{"a":1,"n":1}}}', 'pre-existing nested matches are still found');
}

// 2. Deep merge never writes forbidden keys.
{
  const patch = JSON.parse('{"__proto__":{"polluted":1},"ok":{"constructor":{"prototype":{"bad":1}}}}');
  run({ items: [{ a: 1, meta: {} }] }, where('a', '==', 1), mergeUpdate('meta', patch, { deep: true }));
  ok((({}) as any).polluted === undefined && (({}) as any).bad === undefined, 'deep merge does not pollute Object.prototype');
}

// 3. First result on an immutable pipeline is reflected in `.data` and getStats().
{
  const source = { a: [{ v: 1 }, { v: 1 }] };
  const p = new JsnqPipeline(source).immutable().pipe(where('v', '==', 1), update('v', 2));
  const first = p.first<{ v: number }>();
  ok(first?.v === 2 && (p.data as any).a[0].v === 2, 'first() on an immutable pipeline updates .data');
  ok(source.a[0].v === 1, 'first() on an immutable pipeline leaves the source alone');
  ok(p.getStats().resultsFound === 1, 'first() updates getStats()');
}

// 4. Fast paths agree with the general traversal.
{
  // `length` heads: a nested array can match, so the flat scan must bail out.
  const data = [{ tags: [1, 2, 3] }, { tags: [1] }];
  const general = run(structuredClone({ root: data }), where('length', '==', 3), update('hit', true));
  const flat = run(structuredClone(data), where('length', '==', 3), update('hit', true));
  ok(general.results.length === 1 && flat.results.length === 1, 'length criterion finds nested arrays on a root array');
  const fast = tryFastPipelineMutation(structuredClone(data), [where('length', '==', 3), update('hit', true)]);
  ok(fast === undefined || J(fast.value) === J(flat.data), 'fast mutation bails out (or agrees) on a length criterion');

  // Array items: only `length` and in-range numeric indexes are readable, not prototype members.
  const items = [[1, 2], { push: 1 }, { 0: 5 }, [5]];
  const r = run(structuredClone(items), where('push', '!=', null), update('hit', true));
  ok(J(r.data) === J([[1, 2], { push: 1, hit: true }, { 0: 5 }, [5]]), 'compiled mutation does not read array prototype members');
  const idx = run(structuredClone(items), where('0', '==', 5), update('hit', true));
  ok(idx.results.length === 2, 'numeric index criteria match objects and arrays alike');
  const viaFast = tryFastPipelineMutation(structuredClone(items), [where('push', '!=', null), update('hit', true)]);
  ok(viaFast === undefined || J(viaFast.value) === J(r.data), 'fast mutation agrees with the pipeline on array items');
}

// 5. tryFastMutation is exactly the cascade the stores used to assemble by hand.
{
  const manual = (value: unknown, ops: any[]) => {
    const fast = tryFastPipelineMutation(value, ops, { collectAffectedPaths: true });
    if (fast) return fast;
    const intent = collectPipelineIntent(ops);
    const structural = tryFastStructuralMutation(value, intent);
    if (structural) return structural;
    if (intent.criteria.length > 0 && intent.actions.length > 0 && intent.actions.every(isDeepSugarAction)) {
      return { value: applyDeepSugarPatch(value, intent.criteria, intent.actions), mutations: 1, matched: 0, affectedPaths: null };
    }
    return undefined;
  };
  const rows = () => [{ id: 1, meta: { s: 1 } }, { id: 2, meta: { s: 2 } }];
  const cases: Array<[string, () => unknown, any[]]> = [
    ['flat update', rows, [where('id', '==', 2), update('meta.s', 9)]],
    ['flat delete', rows, [where('id', '>', 0), deleteKey('meta')]],
    ['structural insert', rows, [insert({ id: 3 } as any)]],
    ['sugar patch', () => ({ a: { b: { c: 1 } } }), [where('a.b.c', '==', 1), update({ z: 1 } as any)]],
    ['no fast path', () => ({ a: [{ x: 1 }] }), [where('x', '==', 1), update('x', 2)]],
  ];
  for (const [label, make, ops] of cases) {
    ok(JSON.stringify(tryFastMutation(make(), ops, { collectAffectedPaths: true })) === JSON.stringify(manual(make(), ops)), `tryFastMutation: ${label}`);
  }
}

// 6. Mixed value + delete_element must use the ordered DFS semantics on a flat root array.
{
  const rows = () => [{ id: 1, name: 'one' }, { id: 2, name: 'two' }, { id: 3, name: 'three' }];
  const ids = (data: ReturnType<typeof rows>) => data.map((row) => row.id);
  const input = rows();
  const removed = input[1];
  const ops = [where('id', '===', 2), update('name', 'changed'), deleteElement()];
  const flat = new JsnqPipeline(input).pipe(...ops);
  const [match] = flat.all();
  const nested = new JsnqPipeline({ rows: rows() }).pipe(...ops);
  const nestedMatches = nested.all();
  ok(J(flat.data) === J(nested.data.rows) && J(ids(flat.data)) === '[1,3]', 'mixed update and delete: flat root equals nested DFS');
  ok(match.parent === input && match.parentKey === 1 && J(match.path) === '["1"]', 'mixed update and delete: retains original match location');
  ok(Object.is(match.data, removed) && J(match.data) === J(nestedMatches[0].data), 'mixed update and delete: removed match contains the update');
  ok(flat.getStats().updates === 1 && flat.getStats().deletedElements === 1
    && J(flat.getStats().operations) === '["update name","delete_element at 1"]', 'mixed update and delete: stats record both in order');

  const reversedRows = rows();
  const reversed = new JsnqPipeline(reversedRows).pipe(
    where('id', '===', 2), deleteElement(), update('name', () => String(reversedRows.length)),
  );
  const first = reversed.first<{ id: number; name: string }>();
  ok(J(ids(reversedRows)) === '[1,3]' && first?.name === '2', 'mixed delete then update: callback observes the already shortened array in first()');

  const immutableRows = rows();
  const immutable = new JsnqPipeline(immutableRows, { immutable: 'auto', limit: 1, returnPaths: false, trackOperations: false }).pipe(
    where('id', '>=', 2), deleteKey('name'), deleteElement(), update('name', 'after'),
  );
  const limited = immutable.all();
  const immutableStats = immutable.getStats();
  ok(J(immutableRows) === J(rows()) && J(ids(immutable.data)) === '[1,3]', 'mixed changes: immutable limit preserves input and removes only the first match');
  ok(limited.length === 1 && J(limited[0].data) === '{"id":2,"name":"after"}' && limited[0].path === undefined
    && immutableStats.deletedKeys === 1 && immutableStats.deletedElements === 1
    && immutableStats.updates === 1 && immutableStats.operations.length === 0, 'mixed changes: no paths or log, statistics still track each operation');

  const dryRows = rows();
  const dry = new JsnqPipeline(dryRows).dryRun().pipe(where('id', '>=', 2), update('name', 'planned'), deleteElement());
  ok(dry.count() === 2 && J(dryRows) === J(rows()) && dry.getStats().updates === 2
    && dry.getStats().deletedElements === 2, 'mixed changes: dry run reports all planned deletions without writing');
}

// One deep array owner can produce several results in a single traversal step.
for (const limit of [1, 2]) {
  const input = { fields: [1, 2, 3].map((id) => ({ id, hit: false })) };
  const p = new JsnqPipeline(input, limit === 1 ? {} : { limit }).pipe(where('fields@id', '>', 0), update('hit', true));
  if (limit === 1) p.first();
  else p.all();
  ok(input.fields.every((row, i) => row.hit === (i < limit)) && p.getStats().resultsFound === limit
    && p.getStats().updates === limit, `deep array limit ${limit} stops before applying another action`);
}

// Paths must lose deeper segments when the DFS returns to a sibling, including for sparse matches.
{
  const data = { a: [{ x: 1 }, 2], b: 3, c: { y: 4 } };
  const options = { maxDepth: 10, includeArrays: true, includeObjects: true, buildMeta: true, returnPaths: true };
  const frames = [...dfsIterator(data, options)];
  const paths = [[], ['a'], ['a', '0'], ['a', '0', 'x'], ['a', '1'], ['b'], ['c'], ['c', 'y']];
  ok(J(frames.map(f => f.path)) === J(paths) && frames.every(f => f.path?.length === f.depth),
    'DFS gives each frame the exact path through deep and shallow siblings');
  frames[1].path![0] = 'changed';
  ok(frames[2].path![0] === 'a', 'iterator paths are independent snapshots');

  const matches: TraverseFrame[] = [];
  scanJsonMatches(data, options, value => typeof value === 'number', frame => { matches.push(frame); });
  ok(J(matches.map(f => f.path)) === J([paths[3], paths[4], paths[5], paths[7]])
    && matches[1].parent === data.a && matches[1].parentKey === 1,
    'sparse scans retain unmatched ancestor segments and numeric parent keys');
}

// 7. Codegen honours registerOperator overrides of built-ins (kept last: it replaces '==').
{
  registerOperator('==', (a) => a === 'x');
  const r = run([{ v: 'x' }, { v: 'y' }], where('v', '==', 'y'), update('hit', true));
  ok(J(r.results.map((n: any) => n.v)) === '["x"]', 'an overridden built-in operator is used by the compiled paths');
  registerOperator('==', (a, b) => a == b);
}

if (failures) { console.error(`\n${failures} regression check(s) failed`); process.exit(1); }
console.log('\nAll jsnq regression checks passed.');
