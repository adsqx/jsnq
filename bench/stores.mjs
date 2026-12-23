import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function parseStores(args) {
  const copyOnWriteLabels = new Set(args.filter((a) => a.startsWith('--solid-cow=')).map((a) => a.slice(12)));
  const specs = args
    .filter((a) => !a.startsWith('--'))
    .map((arg) => {
      const match = /^(angular|solid|react):([^=]+)=(.+)$/.exec(arg);
      if (!match)
        throw new Error(
          'Use framework:label=repository-path, e.g. angular:angular-baseline=./angular-signal-store',
        );
      return {
        framework: match[1],
        label: match[2],
        dir: resolve(match[3]),
        cow: copyOnWriteLabels.has(match[2]),
      };
    });
  assert.equal(new Set(specs.map((s) => s.label)).size, specs.length, 'duplicate labels');
  for (const label of copyOnWriteLabels)
    assert(
      specs.some((s) => s.label === label && s.framework === 'solid'),
      '--solid-cow label must identify a Solid package',
    );

  const flags = args.filter((arg) => arg.startsWith('--require-jsnq'));
  assert(flags.length <= 1, 'Duplicate --require-jsnq');
  const required = /^--require-jsnq=(declared|[0-9a-f]{40})$/i.exec(flags[0])?.[1].toLowerCase();
  if (flags.length) {
    assert(required, 'Use --require-jsnq=declared or --require-jsnq=<40 hex digits>');
    assert(specs.length, '--require-jsnq needs a store candidate');
  }

  // Check every candidate before importing any store code or starting a bundle.
  const stores = specs.map(inspectStore);
  if (required) {
    const first = stores[0].description;
    const sha = required === 'declared' ? first.jsnqDeclaredSha : required;
    let hash = required === 'declared' ? first.jsnqDistHash : undefined;
    for (const { description: d, installed } of stores) {
      const prefix = d.label + ': @adsq/jsnq ';
      assert(
        sha && d.jsnqDeclaredSha === sha,
        prefix + 'must declare Git revision ' + (sha ?? 'by full SHA'),
      );
      assert.equal(d.jsnqLockedSha, sha, prefix + 'package-lock.json does not match ' + sha);
      assert.equal(d.jsnqResolvedSha, sha, prefix + 'node_modules/.package-lock.json does not match ' + sha);
      assert(installed, prefix + 'install path or package version differs from the lockfiles');
      hash ??= distHash(resolve(import.meta.dirname, '..'));
      assert.equal(d.jsnqDistHash, hash, prefix + 'dist differs from the reference build');
      d.jsnqVerification = required === 'declared' ? 'declared' : 'local-build';
      d.jsnqVerifiedSha = sha;
    }
  }
  return stores;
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
const deps = (dir) => createRequire(resolve(dir, 'package.json'));
const imp = (file) => import(pathToFileURL(file).href);
const useNpmModule = (dir, id) => imp(deps(dir).resolve(id));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const packageName = '@adsq/jsnq';
const installPath = 'node_modules/' + packageName;
function lockedJsnq(path) {
  try {
    return json(path).packages?.[installPath];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// npm may rewrite an HTTPS Git dependency to SSH in its hidden install lock.
function gitSha(spec) {
  return (
    /^git\+(?:https:\/\/|ssh:\/\/git@)github\.com\/adsqx\/jsnq(?:\.git)?#([a-f0-9]{40})$/i
      .exec(spec)?.[1]
      .toLowerCase() ?? null
  );
}

function inspectStore({ framework, dir, label, cow }) {
  const pkg = json(resolve(dir, 'package.json'));
  const entry = (key) => resolve(dir, pkg.exports[key].import ?? pkg.exports[key].default);
  const root = entry('.');
  const adapter = entry('./jsnq');
  const jsnqPath = dirname(deps(dir).resolve(packageName + '/package.json'));
  const jsnq = json(resolve(jsnqPath, 'package.json'));
  const lock = lockedJsnq(resolve(dir, 'package-lock.json'));
  const actual = lockedJsnq(resolve(dir, 'node_modules/.package-lock.json'));
  const declared = pkg.devDependencies?.[packageName] ?? pkg.dependencies?.[packageName];
  const installed =
    jsnq.name === packageName &&
    typeof jsnq.version === 'string' &&
    jsnq.version === lock?.version &&
    jsnq.version === actual?.version &&
    jsnqPath === resolve(realpathSync(dir), installPath) &&
    [root, adapter].every(
      (file) => dirname(createRequire(file).resolve(packageName + '/package.json')) === jsnqPath,
    );
  const description = {
    framework,
    label,
    cow,
    commit: resolveCommit(dir),
    version: pkg.version,
    distHash: distHash(dir),
    jsnqVersion: jsnq.version,
    jsnqDeclaredSha: gitSha(declared),
    jsnqLockedSha: gitSha(lock?.resolved),
    jsnqResolvedSha: gitSha(actual?.resolved),
    jsnqDistHash: distHash(jsnqPath),
  };
  return { dir, pkg, root, adapter, jsnq, jsnqPath, description, installed };
}

function resolveCommit(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    try {
      return readFileSync(resolve(dir, '.benchmark-commit'), 'utf8').trim();
    } catch {
      return undefined;
    }
  }
}

function distHash(dir) {
  const dist = resolve(dir, 'dist');
  const hash = createHash('sha256');
  const files = readdirSync(dist, { recursive: true })
    .filter((n) => /\.(?:js|mjs)$/.test(n))
    .sort();
  assert(files.length, 'No built JavaScript in ' + dist);
  for (const name of files) {
    hash
      .update(name + '\0')
      .update(readFileSync(resolve(dist, name)))
      .update('\0');
  }
  return hash.digest('hex');
}

export async function setup({ dir, root, adapter: adapterPath, jsnq, jsnqPath, description }) {
  const { framework, cow } = description;
  if (framework === 'angular') await useNpmModule(dir, '@angular/compiler');
  const lib = await imp(root);
  function useJsnqEsm(operator) {
    const entry = jsnq.exports['./operators/' + operator].import;
    return imp(resolve(jsnqPath, typeof entry === 'string' ? entry : entry.default));
  }
  const [adapter, whereModule, updateModule] = await Promise.all([
    imp(adapterPath),
    useJsnqEsm('where'),
    useJsnqEsm('update'),
  ]);
  const where = whereModule.default,
    update = updateModule.default;
  const engine =
    framework === 'angular'
      ? await useNpmModule(dir, '@angular/core')
      : framework === 'solid'
        ? await useNpmModule(dir, 'solid-js/dist/solid.js')
        : undefined;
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
            assert.equal(store.listenerCount(), 0);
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
