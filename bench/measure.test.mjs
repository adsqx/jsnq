import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { storeStages } from './store-stages.mjs';
import { measure, options } from './measure.mjs';
import { parseStores } from './stores.mjs';

test('rejects invalid counts, ambiguous labels and unrelated copy modes', () => {
  for (const flag of [
    '--rows=0',
    '--observers=513',
    '--rounds=1.5',
    '--warmup=-1',
    '--writes=0',
    '--writes=513',
    '--wat=1',
  ]) {
    assert.throws(() => options([flag]));
  }
  assert.equal(options(['--rows=1', '--observers=1']).config.writes, 1);
  assert.throws(() => parseStores(['--require-jsnq=deadbeef']), /40 hex/);
  assert.throws(() => parseStores(['--require-jsnq=declared']), /store candidate/);
  assert.throws(() => parseStores(['--require-jsnq=declared', '--require-jsnq=declared']), /Duplicate/);
  assert.throws(() => parseStores(['angular:s=a', 'solid:s=b']));
  assert.throws(() => parseStores(['react:r=a', '--solid-cow=r']));
});

test('rotates candidates, checks warmups and retains only measured rounds', async () => {
  const events = [];
  const build = (label) => () => ({
    run(n) {
      events.push(label);
      return n;
    },
    verify(v) {
      assert.equal(v, 23);
      return { counter: v };
    },
    dispose() {
      events.push('-');
    },
  });
  const trials = ['A', 'B'].map((label) => ({ label, build: build(label) }));
  const cases = new Map([
    ['read', trials],
    ['skip', trials],
  ]);
  const rows = await measure(cases, options(['--stage=read', '--iterations=23', '--warmup=1', '--rounds=2']));
  assert.equal(events.join(''), 'A-B-B-A-A-B-');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].samplesNs.length, 2);
  assert.equal(rows[1].counter, 23);
  await assert.rejects(measure(cases, options(['--stage=missing'])), /Unknown/);
});

test('a failed correctness check stops a run and releases the fixture', async () => {
  let stopped = false;
  const build = () => ({
    run() {},
    verify() {
      throw new Error('bad output');
    },
    dispose() {
      stopped = true;
    },
  });
  const cases = new Map([['write', [{ label: 'a', build }]]]);
  await assert.rejects(measure(cases, options([])), /bad output/);
  assert(stopped);
});

test('checks the Git declaration, both lockfiles and installed builds before importing the stores', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'jsnq-bench-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const pin = 'git+https://github.com/adsqx/jsnq.git#' + sha;
  const ssh = pin.replace('https://', 'ssh://git@');
  const dep = 'node_modules/@adsq/jsnq';
  const lock = (resolved) => ({ packages: { [dep]: { version: '1.0.0', resolved } } });
  const put = (path, data) => {
    const file = join(tmp, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  };
  for (const id of ['a', 'b']) {
    put(id + '/package.json', {
      devDependencies: { '@adsq/jsnq': pin },
      exports: { '.': { import: './dist/index.js' }, './jsnq': { import: './dist/query.js' } },
    });
    put(id + '/dist/index.js', 'store');
    put(id + '/package-lock.json', lock(pin));
    put(id + '/node_modules/.package-lock.json', lock(ssh));
    put(id + '/' + dep + '/package.json', { name: '@adsq/jsnq', version: '1.0.0' });
    put(id + '/' + dep + '/dist/index.js', 'same engine');
  }
  const specs = ['react:a=' + join(tmp, 'a'), 'react:b=' + join(tmp, 'b')];
  const check = () => parseStores([...specs, '--require-jsnq=declared']);
  assert.throws(() => parseStores([...specs, '--require-jsnq=' + 'b'.repeat(40)]), /must declare/);
  const [{ description }] = check();
  assert.equal(description.jsnqVerification, 'declared');
  assert.equal(description.jsnqVerifiedSha, sha);
  assert.match(description.jsnqDistHash, /^[a-f0-9]{64}$/);
  put('b/' + dep + '/dist/index.js', 'different engine');
  assert.throws(check, /dist differs/);
  put('b/node_modules/.package-lock.json', lock('https://registry.npmjs.org/@adsq/jsnq/-/jsnq-1.0.0.tgz'));
  assert.throws(check, /node_modules\/.package-lock/);
  const [, historical] = parseStores(specs);
  assert.equal(historical.description.jsnqResolvedSha, null);
  assert.equal(historical.description.jsnqVerifiedSha, undefined);
  put('b/package-lock.json', lock(pin.replace('adsqx', 'some-fork')));
  assert.throws(check, /package-lock.json does not match/);
  rmSync(join(tmp, 'a/node_modules/.package-lock.json'));
  assert.throws(check, /node_modules\/.package-lock/);
});

test('batch stages check all rows and count observed changes once per commit', async () => {
  const settings = options([
    '--rows=10',
    '--observers=5',
    '--writes=3',
    '--rounds=1',
    '--warmup=0',
    '--iterations=2',
  ]);
  const factory = {
    label: 'fake',
    framework: 'react',
    create(data) {
      const notify = [];
      return {
        raw: () => data,
        watch([, i], runs, indexed) {
          assert(indexed);
          runs.push(0);
          let price = data.prices[i].price;
          notify.push(() => {
            if (price !== data.prices[i].price) runs[i]++;
            price = data.prices[i].price;
          });
          return { read: () => price, stop() {} };
        },
        mutate(fn) {
          fn(data);
          for (const sync of notify) sync();
        },
        cleanup() {},
      };
    },
  };
  const stages = new Map();
  storeStages(
    (name, label, build) => {
      if (['batch-sparse', 'batch-repeat'].includes(name)) stages.set(name, [{ label, build }]);
    },
    factory,
    settings.config,
  );
  const rows = await measure(stages, settings);
  // Sparse targets 0, 3 and 6. Only the first two are watched.
  assert.deepEqual(
    rows.map((r) => [r.stage, r.checksum, r.changedEvaluations, r.siblingEvaluations]),
    [
      ['batch-sparse', 26, 4, 0],
      ['batch-repeat', 29, 2, 0],
    ],
  );
});
