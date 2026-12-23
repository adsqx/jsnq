/** Copy-on-write for JSON-like store containers. No dependency on a reactive runtime. */
import { hasOwn, isForbiddenSegment, isNumericSegment, isObject, type JsonContainer } from '../guards';

/**
 * One per state owner. A read that hands out a container calls observe(); the next write
 * starts a fresh generation. Writes without an intervening observation reuse owned copies.
 * This protects snapshots from later writes through the store, not from caller-side mutation.
 */
export class JsonWriteOwnership {
  private readonly owners = new WeakMap<object, number>();
  private generation = 0;
  private observed = true;

  observe(): void { this.observed = true; }

  beginWrite(): void {
    if (!this.observed) return;
    this.generation++;
    this.observed = false;
  }

  own<T extends object>(value: T): T {
    if (this.owners.get(value) === this.generation) return value;
    const copy = (Array.isArray(value) ? value.slice() : { ...value }) as T;
    this.owners.set(copy, this.generation);
    return copy;
  }

  private fresh(array: boolean): JsonContainer {
    const value = (array ? [] : {}) as JsonContainer;
    this.owners.set(value, this.generation);
    return value;
  }

  /** Updates a non-root path and reports the nearest ancestor replaced because its shape did not fit. */
  update<T extends object>(
    root: T, segments: readonly string[], next: (previous: unknown, existed: boolean) => unknown,
    onReplaced?: (depth: number) => void,
  ): T {
    if (!segments.length) return root;
    this.beginWrite();
    return this.updateAt(root as JsonContainer, segments, 0, next, onReplaced) as T;
  }

  private updateAt(
    node: JsonContainer, segments: readonly string[], index: number,
    next: (previous: unknown, existed: boolean) => unknown, onReplaced: ((depth: number) => void) | undefined,
  ): JsonContainer {
    const key = segments[index]!;
    if (isForbiddenSegment(key)) throw new Error(`Unsafe path segment '${key}'`);
    const present = hasOwn(node, key);
    const child = present ? node[key] : undefined;
    let value: unknown;
    if (index + 1 === segments.length) {
      value = next(child, present);
    } else {
      const wantArray = isNumericSegment(segments[index + 1]);
      if (isObject(child) && (!wantArray || Array.isArray(child))) {
        value = this.updateAt(child, segments, index + 1, next, onReplaced);
      } else {
        value = this.updateAt(this.fresh(wantArray), segments, index + 1, next, undefined);
        onReplaced?.(index + 1);
      }
    }
    // Copy on the way back up. Equal leaves and already owned children keep their
    // parent identity. An absent key assigned undefined is still an insertion.
    if (present && Object.is(child, value)) return node;
    const holder = this.own(node);
    if (Array.isArray(holder) && isNumericSegment(key)) holder[Number(key)] = value;
    else holder[key] = value;
    return holder;
  }

  /** Removes an object key or splices an array index without mutating an observed container. */
  remove<T extends object>(root: T, segments: readonly string[]): T {
    if (!segments.length) return root;
    this.beginWrite();
    return this.removeAt(root as JsonContainer, segments, 0) as T;
  }

  private removeAt(node: JsonContainer, segments: readonly string[], index: number): JsonContainer {
    const key = segments[index]!;
    if (isForbiddenSegment(key)) throw new Error(`Unsafe path segment '${key}'`);
    if (index + 1 < segments.length) {
      const child = hasOwn(node, key) ? node[key] : undefined;
      if (!isObject(child)) return node;
      const next = this.removeAt(child, segments, index + 1);
      if (next === child) return node;
      const holder = this.own(node);
      holder[key] = next;
      return holder;
    }
    if (Array.isArray(node) && isNumericSegment(key)) {
      if (Number(key) >= node.length) return node;
      const holder = this.own(node);
      holder.splice(Number(key), 1);
      return holder;
    }
    if (!hasOwn(node, key)) return node;
    const holder = this.own(node);
    delete holder[key];
    return holder;
  }
}
