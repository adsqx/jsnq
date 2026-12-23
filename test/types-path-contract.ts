import type { Draft, Path, PathValue } from '../src/synced/core/types';

type Model = {
  user: {
    profile: {
      name: string;
      scores: number[];
    };
  };
};

const top: Path<Model> = 'user';
const nested: Path<Model> = 'user.profile.name';
const arrayDot: Path<Model> = 'user.profile.scores.0';
const arrayBracket: Path<Model> = 'user.profile.scores.[0]';

const name: PathValue<Model, 'user.profile.name'> = 'Ada';
const score: PathValue<Model, 'user.profile.scores.0'> = 42;

void [top, nested, arrayDot, arrayBracket, name, score];

// @ts-expect-error unknown object key
const invalid: Path<Model> = 'user.settings.theme';
void invalid;

type Row = readonly [id: number, person: { readonly name: string }, active?: boolean];
const row: Draft<Row> = [1, { name: 'Ann' }];
row[1].name = 'Ada';
row[2] = true;
// @ts-expect-error a tuple cannot use the second slot's type for its first slot
row[0] = { name: 'Ann' };
// @ts-expect-error a fixed tuple has no fourth slot
row[3] = false;
const variadic: Draft<readonly [number, ...string[]]> = [42, 'ok'];
// @ts-expect-error rest element type is preserved
variadic[1] = 17;

type Matrix = { rows: readonly Row[] };
const literal = 'rows[0][1].name';
const attached: PathValue<Matrix, typeof literal> = 'Ada';
const dotted: PathValue<Matrix, 'rows.[0].[0]'> = 3;
void [attached, dotted];
// @ts-expect-error a numeric path must resolve to the right tuple slot
const wrongIndex: PathValue<Matrix, 'rows.0.0'> = 'Ada';
// @ts-expect-error a dotted bracket path is also checked
const wrongBracket: PathValue<Matrix, 'rows.[0].[1].name'> = 3;
// @ts-expect-error only tuple position one has a name
const wrongKey: Path<Matrix> = 'rows.0.0.name';
// @ts-expect-error a fixed tuple has no position 3
const wrongPosition: Path<Matrix> = 'rows.0.3';

declare const dynamicIndex: number;
const dynamic: Path<Model> = `user.profile.scores.${dynamicIndex}`;
void dynamic;
