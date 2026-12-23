import assert from 'node:assert/strict';
import { assign } from './stores.mjs';

export function storeStages(add, factory, { rows, depth, observers }) {
  const deep = [...Array.from({ length: depth }, (_, i) => 'level' + i), 'value'];
  const row = (i) => ['prices', i, 'price'];
  const first = row(0);
  const create = () =>
    factory.create({
      ...deep.reduceRight((value, key) => ({ [key]: value }), 1),
      prices: Array.from({ length: rows }, (_, id) => ({ id, price: id })),
    });
  const path = (keys) => (!['solid', 'angular'].includes(factory.framework) ? keys : keys.join('.'));
  const stage = (name, trial) =>
    add(name, factory.label, () => {
      const store = create();
      const test = trial(store);
      return {
        ...test,
        dispose() {
          test.dispose?.();
          store.cleanup();
        },
      };
    });

  stage('read', (store) => ({
    run(n) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += store.read(deep);
      return sum;
    },
    verify: (sum, n) => assert.equal(sum, n),
  }));

  const write = (target, resolve) => (store) => {
    const set = resolve(store);
    return {
      run(n) {
        for (let i = 1; i <= n; i++) set(i + 1);
      },
      verify: (_, n) => assert.equal(store.read(target), n + 1),
    };
  };
  const byPath = (keys) => {
    const p = path(keys);
    return (store) => (value) => store.writePath(p, value);
  };
  stage('write', write(deep, byPath(deep)));
  stage('array-write', write(first, byPath(first)));
  if (factory.framework) {
    // Older builds are still usable as path-write baselines.
    const probe = create();
    const live = probe.state !== undefined;
    probe.cleanup();
    if (live) {
      stage(
        'state',
        write(deep, (store) => (value) => assign(store.state, deep, value)),
      );
      stage(
        'state-cached',
        write(deep, (store) => {
          let parent = store.state;
          for (const key of deep.slice(0, -1)) parent = parent[key];
          return (value) => {
            parent.value = value;
          };
        }),
      );
    }
    stage('live-query', (store) => {
      const current = store.jsnq(rows - 1);
      assert.equal(current.read(), rows - 1);
      return {
        run(n) {
          let sum = 0;
          for (let i = 0; i < n; i++) {
            current.mutate();
            sum += current.read();
          }
          return sum;
        },
        verify(sum, n) {
          assert.equal(sum, n * (rows - 1) + n * (n + 1) / 2);
          assert.equal(current.plain(), rows - 1 + n);
        },
        dispose: current.close,
      };
    });
    stage('batch', (store) => ({
      run(n) {
        for (let i = 1; i <= n; i++)
          store.mutate((state) => {
            assign(state, deep, i + 1);
            state.prices[0].price = i;
          });
      },
      verify(_, n) {
        assert.equal(store.read(deep), n + 1);
        assert.equal(store.read(first), n);
      },
    }));
  }

  // Force all lazy readers as well as eager subscribers to see the same sequence of values.
  const observed = (indexed) => (store) => {
    const runs = [];
    const watches = Array.from({ length: observers }, (_, i) => store.watch(row(i), runs, indexed));
    for (const [i, w] of watches.entries()) assert.equal(w.read(), i);
    const start = runs.slice();
    const set = byPath(first)(store);
    return {
      run(n) {
        let sum = 0;
        for (let i = 1; i <= n; i++) {
          set(i + 1);
          for (const w of watches) sum += w.read();
        }
        return sum;
      },
      verify(sum, n) {
        assert.equal(sum, (n * (n + 3)) / 2 + (n * observers * (observers - 1)) / 2);
        for (const [i, w] of watches.entries()) assert.equal(w.read(), i === 0 ? n + 1 : i);
        const counts = runs.map((v, i) => v - start[i]);
        assert.equal(counts[0], n);
        return {
          changedEvaluations: counts[0],
          siblingEvaluations: counts.slice(1).reduce((a, b) => a + b, 0),
        };
      },
      dispose() {
        for (const w of watches) w.stop();
      },
    };
  };
  stage('notify', observed(true));
  if (factory.framework === 'react') stage('notify-selector', observed(false));
}
