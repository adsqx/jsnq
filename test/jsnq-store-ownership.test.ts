import { expect, test } from 'bun:test';
import { JsonWriteOwnership, jsonSpliceStart, mergeJsonArrayRanges } from '../src/data-engine';

test('detaches observed generations and shares untouched branches', () => {
  const owns = new JsonWriteOwnership();
  const initial = { changed: { count: 0 }, stable: { count: 0 } };
  const path = ['changed', 'count'];
  const first = owns.update(initial, path, () => 1);
  const next = owns.update(first, path, () => 2);
  expect(next).toBe(first);
  expect(initial.changed.count).toBe(0);
  expect(next.stable).toBe(initial.stable);
  owns.observe();
  const third = owns.update(next, path, () => 3);
  expect(next.changed.count).toBe(2);
  expect(third.changed.count).toBe(3);
  expect(third.changed).not.toBe(next.changed);
  expect(third.stable).toBe(next.stable);
});

test('reports the first changed container; removals splice without editing snapshots', () => {
  const owns = new JsonWriteOwnership();
  const initial: { a: unknown } = { a: { old: 1 } };
  const replacements: number[] = [];
  const next = owns.update(initial, ['a', '0', 'b', 'c'], () => 1, depth => replacements.push(depth));
  expect(replacements).toEqual([1]);
  expect(next).toEqual({ a: [{ b: { c: 1 } }] });
  expect(initial).toEqual({ a: { old: 1 } });
  owns.observe();
  const removed = owns.remove(next, ['a', '0']);
  expect(removed).toEqual({ a: [] });
  expect(next).toEqual({ a: [{ b: { c: 1 } }] });
  expect(() => owns.update(removed, ['a', 'constructor', 'x'], () => 0)).toThrow('Unsafe path segment');
});

test('array ranges normalize negative/fractional offsets and merge whole-branch writes', () => {
  expect([-Infinity, -5.8, -2.7, -0.5, 1.8, 8, Infinity, NaN].map(x => jsonSpliceStart(x, 5)))
    .toEqual([0, 0, 3, 0, 1, 5, 5, 0]);
  expect(mergeJsonArrayRanges({ from: 4, until: 6 }, { from: 5, until: 10 })).toEqual({ from: 4, until: 10 });
  expect(mergeJsonArrayRanges({ from: 4, until: 6 }, null)).toBeNull();
});

test('equal writes and absent removals do not detach observed ancestors', () => {
  const owns = new JsonWriteOwnership();
  const data = { rows: [{ n: NaN }], zero: -0 };
  expect(owns.update(data, ['rows', '0', 'n'], () => NaN)).toBe(data);
  expect(owns.remove(data, ['rows', '0', 'missing'])).toBe(data);
  expect(owns.remove(data, ['rows', '1'])).toBe(data);
  const added = owns.update(data, ['rows', '0', 'flag'], () => undefined);
  expect(added).not.toBe(data);
  expect(Object.hasOwn(added.rows[0]!, 'flag')).toBe(true);
  expect(Object.hasOwn(data.rows[0]!, 'flag')).toBe(false);
  owns.observe();
  expect(owns.update(added, ['zero'], () => 0)).not.toBe(added);
  expect(Object.is(added.zero, -0)).toBe(true);
});
