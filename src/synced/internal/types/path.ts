/** Path-string and JSON value typing helpers (type-level only, no runtime). */

export type Primitive = string | number | boolean | null | undefined;
export type JsonLike = Primitive | JsonLike[] | { [k: string]: JsonLike };

/** Homomorphic mapping preserves tuple positions, rest elements and optional fields. */
export type Draft<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object ? { -readonly [K in keyof T]: Draft<T[K]> } : T;

// Path strings for object/array structures: dot notation (users.0.name) and bracket indexes (users[0].name).
// Depth-limited recursion avoids TS "excessively deep" errors.
type _Prev = [never, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

type TupleIndex<T> = keyof T & `${number}`;
type TuplePath<T, D extends number> = {
  [K in TupleIndex<T>]: K | `[${K}]` | (D extends 0 ? never : `${K}.${PathRec<T[K], _Prev[D]>}` | `[${K}].${PathRec<T[K], _Prev[D]>}`)
}[TupleIndex<T>];
// A decimal string such as "0.3" can be two indexes. Keep the integer boundary
// on nested arrays while accepting dynamic number indexes for ordinary rows.
type ArrayIndex<U> = U extends readonly unknown[] ? `${bigint}` : `${number}`;
type NestedArrayPath<T, D extends number> = D extends 0 ? never : `${ArrayIndex<T>}.${PathRec<T, _Prev[D]>}` | `[${number}].${PathRec<T, _Prev[D]>}`;
type ObjectPathSegment<K extends string, V, D extends number> = `${K}` | (D extends 0 ? never : `${K}.${PathRec<V, _Prev[D]>}`);

type PathRec<T, D extends number> =
  T extends ReadonlyArray<infer U> | (infer U)[]
    ? // array: numeric or bracketed index, optionally followed by nested path
      number extends T['length'] ? ArrayIndex<U> | `[${number}]` | NestedArrayPath<U, D> : TuplePath<T, D>
    : T extends object
      ? // object: key or nested key
        { [K in Extract<keyof T, string>]: ObjectPathSegment<K, T[K], D> }[Extract<keyof T, string>]
      : never;

// Public default: depth 6 (tunable via PathWithDepth)
export type Path<T> = PathRec<T, 6>;
export type PathWithDepth<T, D extends number> = PathRec<T, D>;

// Split a string type by '.'
export type Split<S extends string> = S extends `${infer A}.${infer B}` ? [A, ...Split<B>] : [S];

type ResolveKey<T, K extends string> =
  T extends null | undefined ? undefined
  : K extends keyof T ? T[K]
  : T extends readonly unknown[] ? K extends `${number}` ? number extends T['length'] ? T[number] : unknown : unknown
  : unknown;

// Normalize attached and dotted numeric brackets while leaving ordinary dotted keys alone.
type Normalize<P extends string> = P extends `${infer A}[${infer I extends number}]${infer Tail}`
  ? Normalize<`${A}${A extends '' | `${string}.` ? '' : '.'}${I}${Tail}`> : P;

type PathValueRec<T, P extends string> =
  P extends `${infer K}.${infer R}` ? PathValueRec<ResolveKey<T,K>, R> : ResolveKey<T,P>;

export type PathValue<T, P extends string> = PathValueRec<T, Normalize<P>>;
export type KeyFor<V> = V extends readonly unknown[] ? number : string;

// Bracket-path variant (array indexes as [number])
type BracketPathRec<T, D extends number> =
  T extends ReadonlyArray<infer U> | (infer U)[]
    ? `[${number}]` | (D extends 0 ? never : `[${number}].${BracketPathRec<U, _Prev[D]>}`)
    : T extends object
      ? { [K in Extract<keyof T, string>]: `${K}` | (D extends 0 ? never : `${K}.${BracketPathRec<T[K], _Prev[D]>}`) }[Extract<keyof T, string>]
      : never;

export type BracketPath<T> = BracketPathRec<T, 6>;
export type BracketPathWithDepth<T, D extends number> = BracketPathRec<T, D>;
