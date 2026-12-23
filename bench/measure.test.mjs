import assert from 'node:assert/strict';
import test from 'node:test';
import { measure, options } from './measure.mjs';
import { parseStores } from './stores.mjs';

test('rejects invalid counts, ambiguous labels and unrelated copy modes', () => {
  for (const flag of ['--rows=0', '--observers=513', '--rounds=1.5', '--warmup=-1', '--wat=1']) {
    assert.throws(() => options([flag]));
  }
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
