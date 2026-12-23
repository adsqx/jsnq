/**
 * String-keyed two-generation cache. Hits in the older map promote through the same bounded
 * insert as new values. The previous map is discarded in O(1). Values must not be undefined.
 */
export class GenerationalCache<V> {
  private current = new Map<string, V>();
  private previous = new Map<string, V>();
  private dropped = 0;

  constructor(private limit: number) {
    this.resize(limit);
  }

  /** Slots across both generations, including promotions shared by the two maps. */
  get size(): number { return this.current.size + this.previous.size; }
  get evictions(): number { return this.dropped; }

  resize(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Expected a positive integer cache limit');
    this.limit = limit;
    if (this.current.size > limit || this.previous.size > limit) {
      this.dropped += this.size;
      this.current.clear();
      this.previous.clear();
    }
  }

  get(key: string): V | undefined {
    const hit = this.current.get(key);
    if (hit !== undefined) return hit;
    const stale = this.previous.get(key);
    return stale === undefined ? undefined : this.set(key, stale);
  }

  set(key: string, value: V): V {
    if (this.current.size >= this.limit && !this.current.has(key)) {
      this.dropped += this.previous.size;
      this.previous = this.current;
      this.current = new Map();
    }
    this.current.set(key, value);
    return value;
  }

  clear(): void {
    this.current.clear();
    this.previous.clear();
    this.dropped = 0;
  }
}
