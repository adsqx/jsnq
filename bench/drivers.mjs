// Framework drivers and their cleanup contracts are identical in Node and Chromium.
export function equal(actual, expected, message = 'Unexpected benchmark result') {
  if (!Object.is(actual, expected)) throw new Error(message + ' (received ' + actual + ', expected ' + expected + ')');
}

export const select = (root, path) => {
  for (const key of path) root = root[key];
  return root;
};
export const assign = (root, path, value) => {
  for (let i = 0; i < path.length - 1; i++) root = root[path[i]];
  root[path.at(-1)] = value;
};
let serial = 0;

export function createDriver(description, lib, adapter, engine, where, update) {
  const { framework, cow } = description;
  return {
    ...description,
    create(initial) {
      const name = 'harness-' + serial++;
      if (framework === 'react') {
        const store = lib.createReactSignalStore(initial);
        return {
          get state() {
            return store.state;
          },
          writePath: (p, n) => store.setValue(p, n),
          read: (p) => select(store.getSnapshot(), p),
          branch: (p) => select(store.getSnapshot(), p),
          raw: () => store.getSnapshot(),
          set: (p, n) => store.setValue(p, n),
          mutate: (fn) => store.batch(fn),
          splice: (index, v) => store.batch((d) => d.prices.splice(index, 1, v)),
          watch(p, runs, indexed = false) {
            const key = runs.length;
            runs.push(0);
            const projection = (root) => {
              runs[key]++;
              return select(root, p);
            };
            let value;
            if (indexed && store.subscribePath) {
              value = projection(store.getSnapshot());
              const stop = store.subscribePath(p, () => {
                value = projection(store.getSnapshot());
              });
              return { read: () => value, stop };
            }
            const stop = store.subscribeSelector(projection, (current) => {
              value = current;
            });
            value = select(store.getSnapshot(), p);
            return { read: () => value, stop };
          },
          jsnq(id) {
            const branch = adapter.jsnq(store, ['prices']);
            const target = where('id', '===', id);
            const inc = update('price', (n) => n + 1);
            const selected = branch.$liveQueryOne(target);
            return {
              mutate: () => branch.$mutate(target, inc),
              read: () => selected.select(store.getSnapshot())?.price,
              plain: () => branch.$queryOne(target)?.price,
              close() {},
            };
          },
          cleanup() {
            equal(store.listenerCount(), 0, 'Leaked subscriptions');
          },
        };
      }
      const angular = framework === 'angular';
      const registry = angular ? new lib.SignalStore(null) : undefined;
      const exposed = angular
        ? registry.createStore(initial, name)
        : lib.createSolidStore(initial, name, cow ? { mutationMode: 'copy-on-write' } : undefined);
      const store = angular ? exposed : exposed.store;
      const api = angular ? registry.getStore(name) : exposed;
      const draft = store.$draft;
      return {
        get state() {
          return api.state;
        },
        writePath: (p, n) => api.setValue(p, n),
        read: (p) => select(store, p)(),
        branch: (p) => select(store, p)(),
        raw: () => (angular ? api.returnStore() : store()),
        set: (p, n) => assign(draft, p, n),
        mutate: (fn) => api.batch((state) => fn(state ?? draft)),
        splice: (index, v) => draft.prices.splice(index, 1, v),
        watch(p, runs) {
          const key = runs.length;
          runs.push(0);
          const projection = () => {
            runs[key]++;
            return select(store, p)();
          };
          if (angular) return { read: engine.computed(projection), stop() {} };
          return engine.createRoot((dispose) => ({ read: engine.createMemo(projection), stop: dispose }));
        },
        jsnq(id) {
          const branch = store.prices;
          const target = where('id', '===', id);
          const inc = update('price', (n) => n + 1);
          const selected = branch.$liveQueryOne(target);
          return {
            mutate: () => branch.mutate(target, inc),
            read: () => selected()?.price,
            plain: () => branch.$queryOne(target)?.price,
            close: () => selected.dispose?.(),
          };
        },
        cleanup() {
          if (angular) registry.destroyStore(name);
          else api.destroy();
        },
      };
    },
  };
}
