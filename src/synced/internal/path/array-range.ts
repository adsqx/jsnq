/** Array mutation footprint shared by frameworks, before adapter-specific signal notifications. */
export interface JsonArrayRange { from: number; until: number }

/** First index potentially affected by native splice (including negative and fractional indices). */
export function jsonSpliceStart(start: unknown, length: number): number {
  const offset = Math.trunc(Number(start)) || 0;
  return offset < 0 ? Math.max(length + offset, 0) : Math.min(offset, length);
}

/** Like an exact path invalidation, but for part of an array. A full branch invalidation is null. */
export function mergeJsonArrayRanges(a: JsonArrayRange | null, b: JsonArrayRange | null): JsonArrayRange | null {
  return a && b ? { from: Math.min(a.from, b.from), until: Math.max(a.until, b.until) } : null;
}
