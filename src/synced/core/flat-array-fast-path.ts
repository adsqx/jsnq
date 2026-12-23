import type { Action, CompiledCriterion, InsertAction, PipelineStats, SearchOptions, SearchResultNode } from './types';
import { cloneJson } from './utils';
import { applyValueAction, isValueAction, prepareActions } from './actions';
import { compileFlatMutation } from './compiled-mutation';
import { resolveRun } from '../internal/run-options';
import { flatMatcher, hasNestedCriterionCandidate, isFlatScanEligible } from '../internal/fastpath/shared';

export { hasNestedCriterionCandidate };

/**
 * Fast path for the most common large-data shape: a flat root array filtered by non-deep criteria
 * and mutated with value actions only, one delete_element or one relative insert. A single linear scan
 * with actions prepared once instead of the generic DFS; returns null whenever nested descendants
 * could match, so results stay identical to the full traversal.
 */

type FastPathParams<TData> = {
  data: TData;
  criteria: ReadonlyArray<CompiledCriterion>;
  actions: ReadonlyArray<Action>;
  options: Readonly<SearchOptions>;
  stats: PipelineStats;
  warnedUnknownOps: Set<string>;
  immutableApplied: boolean;
};

export type FlatArrayFastPathResult<TData> = { data: TData; results: SearchResultNode<TData, unknown, string | number>[]; immutableApplied: boolean };

export function executeFlatArrayFastPath<TData>(params: FastPathParams<TData>): FlatArrayFastPathResult<TData> | null {
  const { criteria, actions, options, stats } = params;
  const isDeleteElementOnly = actions.length === 1 && actions[0]!.type === 'delete_element';
  const relativeInsert = getRelativeInsert(actions);
  const valueOnly = !isDeleteElementOnly && !relativeInsert;
  // Mixed node and value actions must execute in order (a callback can observe an earlier removal).
  if (valueOnly && (actions.length === 0 || !actions.every(isFlatValueAction))) return null;
  if (!isFlatScanEligible(params.data, criteria, options)) return null;

  const { limit, hasLimit, shouldClone, needPaths } = resolveRun(options, actions.length);
  const workingData = shouldClone && !params.immutableApplied ? cloneJson(params.data) : params.data;
  const items = workingData as unknown[];
  const immutableApplied = params.immutableApplied || shouldClone;

  // Whole-loop codegen (match + mutate in one inlined function); skipped with a limit/earlyTermination
  // (the compiled loop cannot truncate) and for delete_element / relative insert.
  const compiledMutation = !hasLimit && valueOnly ? compileFlatMutation<unknown>(criteria, actions) : null;
  if (compiledMutation) {
    stats.nodesVisited += items.length + 1;
    if (items.length > 0) stats.maxDepth = Math.max(stats.maxDepth, 1);
    const results = compiledMutation(items, {
      immutable: shouldClone && !params.immutableApplied,
      dryRun: !!options.dryRun,
      needPaths,
      strictPathsWarn: !!options.strictPathsWarn,
      clone: cloneJson,
      trackOperations: options.trackOperations,
    }, stats) as SearchResultNode<TData, unknown, string | number>[];
    return { data: workingData, results, immutableApplied };
  }

  // Interpreter scan. delete_element / relative insert have no prepared actions: they are applied once after the scan.
  const preparedActions = valueOnly ? prepareActions(actions) : [];
  const matches = flatMatcher(criteria, options, { warnedUnknownOps: params.warnedUnknownOps, warnings: stats.warnings });
  const results: SearchResultNode<TData, unknown, string | number>[] = [];
  stats.nodesVisited++;
  if (items.length > 0) stats.maxDepth = Math.max(stats.maxDepth, 1);
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    stats.nodesVisited++;
    if (!matches(item)) continue;

    stats.resultsFound++;
    for (const prepared of preparedActions) applyValueAction(item, prepared, options, stats);
    results.push({
      data: item as TData,
      path: needPaths ? [String(index)] : undefined,
      depth: 1,
      parent: workingData,
      parentKey: index,
    });
    if (limit && results.length >= limit) break;
  }

  if (isDeleteElementOnly) deleteMatched(items, results, options, stats);
  else if (relativeInsert) insertAroundMatched(items, relativeInsert, results, options, stats);
  return { data: workingData, results, immutableApplied };
}

type Matches = ReadonlyArray<SearchResultNode<unknown, unknown, string | number>>;

/** Preserve holes as native splice would, including when a hole overwrites an occupied slot. */
function moveSlot(items: unknown[], from: number, to: number): void {
  const value = items[from];
  if (value === undefined && !(from in items)) delete items[to];
  else items[to] = value;
}

function deleteMatched(items: unknown[], results: Matches, options: Readonly<SearchOptions>, stats: PipelineStats): void {
  if (results.length === 0) return;
  stats.deletedElements += results.length;
  if (!options.dryRun) {
    // Matches arrive in ascending index order: compact once instead of N descending splices (O(n²) for half a large array).
    let writeIndex = results[0]!.parentKey as number;
    let cursor = 0;
    for (let readIndex = writeIndex; readIndex < items.length; readIndex++) {
      if (cursor < results.length && results[cursor]!.parentKey === readIndex) {
        cursor++;
        continue;
      }
      moveSlot(items, readIndex, writeIndex++);
    }
    items.length = writeIndex;
  }
  if (options.trackOperations !== false) {
    for (const node of results) stats.operations.push(`delete_element at ${node.parentKey}`);
  }
}

function insertAroundMatched(items: unknown[], { data, position, key }: InsertAction, results: Matches, options: Readonly<SearchOptions>, stats: PipelineStats): void {
  if (results.length === 0) return;
  if (!options.dryRun) {
    // Stable original indices let us expand once and write backwards in O(n).
    // Searching by value would also conflate two occurrences of the same reference.
    let read = items.length - 1;
    let write = read + results.length;
    items.length = write + 1;
    for (let cursor = results.length - 1; cursor >= 0; cursor--) {
      const index = results[cursor]!.parentKey as number;
      while (read > index) moveSlot(items, read--, write--);
      if (position === 'after') items[write--] = data;
      if (read !== write) moveSlot(items, read, write);
      read--;
      write--;
      if (position === 'before') items[write--] = data;
    }
  }
  stats.inserted += results.length;
  if (options.trackOperations !== false) {
    const label = `insert ${position} ${typeof key === 'number' ? `index=${key}` : (key ?? '')}`;
    for (let i = 0; i < results.length; i++) stats.operations.push(label);
  }
}

const isFlatValueAction = (action: Action): boolean => isValueAction(action.type);

function getRelativeInsert(actions: ReadonlyArray<Action>): InsertAction | null {
  const action = actions[0];
  return actions.length === 1 && action?.type === 'insert' && (action.position === 'before' || action.position === 'after')
    ? action
    : null;
}
