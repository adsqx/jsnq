import assert from 'node:assert/strict';
import {
  createJsonPathPlan,
  createJsonPathPlanFromSegments,
  getJsonPlanCacheStats,
  splitJsonPath,
  readJsonPath,
  writeJsonPath,
  writeJsonPathValue,
  JsonWriteOwnership,
  cloneJsonData,
} from '../dist/data-engine.js';
import { JsnqPipeline, tryFastPipelineMutation, where, update } from '../dist/synced/index.js';

export function engineStages(add, { depth, rows }) {
  const keys = [...Array.from({ length: depth }, (_, i) => 'level' + i), 'value'];
  const path = keys.join('.');
  const make = () => keys.reduceRight((value, key) => ({ [key]: value }), 1);
  const plan = createJsonPathPlan(path);
  const records = Array.from({ length: rows }, (_, id) => ({ id, price: 1 }));
  const target = rows - 1;
  const ops = [where('id', '===', target), update('price', 2)];
  const stage = (name, build) => add(name, 'JSNQ', build);

  for (const [name, run, expected] of [
    ['split', () => splitJsonPath(path).length, keys.length],
    ['plan', () => createJsonPathPlanFromSegments(keys).segments.length, keys.length],
    ['cache', () => createJsonPathPlan(path).segments.length, keys.length],
    [
      'read-plan',
      (() => {
        const data = make();
        return () => readJsonPath(data, plan);
      })(),
      1,
    ],
    ['clone', () => cloneJsonData(records)[target].price, 1],
    ['query', () => new JsnqPipeline(records).pipe(ops[0]).first().id, target],
    ['fast-mutation', () => tryFastPipelineMutation(records, ops).value[target].price, 2],
    [
      'pipeline',
      () => {
        const pipeline = new JsnqPipeline(records, { immutable: true }).pipe(...ops);
        pipeline.all();
        return pipeline.data[target].price;
      },
      2,
    ],
  ]) {
    stage(name, () => {
      const before = getJsonPlanCacheStats();
      return {
        run(n) {
          let sum = 0;
          for (let i = 0; i < n; i++) sum += run();
          return sum;
        },
        verify(sum, n) {
          assert.equal(sum, n * expected);
          assert.equal(records[target].price, 1);
          if (name === 'cache') {
            const hits = getJsonPlanCacheStats().hits - before.hits;
            assert.equal(hits, n);
            return { hits };
          }
        },
      };
    });
  }
  for (const name of ['write-plan', 'write-result', 'cow-reuse', 'cow-snapshot']) {
    stage(name, () => {
      const owner = new JsonWriteOwnership();
      const original = make();
      let data = original;
      const snapshot = name === 'cow-snapshot';
      const write =
        name === 'write-plan'
          ? (i) => writeJsonPathValue(data, plan, i)
          : name === 'write-result'
            ? (i) => writeJsonPath(data, plan, i)
            : (i) => {
                if (snapshot) owner.observe();
                data = owner.update(data, keys, () => i);
              };
      return {
        run(n) {
          for (let i = 1; i <= n; i++) write(i + 1);
        },
        verify(_, n) {
          assert.equal(readJsonPath(data, plan), n + 1);
          if (name.startsWith('cow-')) assert.equal(readJsonPath(original, plan), 1);
        },
      };
    });
  }
}
