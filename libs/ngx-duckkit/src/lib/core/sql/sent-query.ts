import {
  LOST_IN_QUOTES,
  MAX_BOUND_SIZE,
  MAX_BOUND_VALUES,
  QUOTED,
} from './constants';
import { literalOf, plainValue } from './literals';
import { placesOf } from './sql';
import { PlacedValue, PlainValue, SentQuery, SqlQuery } from './types';

/**
 * What DuckDB gets for a query. DuckDB-WASM binds each number as a `DOUBLE`, for which DuckDB
 * casts the column in a filter, and `NULL` as text, which it does not calculate with. So those go
 * into the text, where DuckDB reads them as they are, and so do bytes, which cannot be bound.
 *
 * Text and booleans are bound, unless they are too much for DuckDB-WASM: then they go into the
 * text as well. In a query written by hand every value is bound, as nobody knows where it goes.
 */
export function toSentQuery(query: SqlQuery): SentQuery {
  const { text } = query;
  const places = placesOf(query);
  const { ignored, isKnown } = findPlaces(text, places);
  const values = query.params
    .map((value, i) => ({ value: plainValue(value), at: places[i] ?? -1 }))
    .filter((_, i) => !ignored.has(i));

  const sent = write(
    text,
    values,
    isKnown,
    (value) => typeof value !== 'string' && typeof value !== 'boolean',
  );
  if (isLight(sent) && sent.params.length <= MAX_BOUND_VALUES) return sent;

  const written = write(text, values, isKnown, () => true);
  if (isLight(written)) return written;
  throw new RangeError(
    `[ngx-duckkit] The values take more than the ${MAX_BOUND_SIZE / 1000} KB that DuckDB-WASM can bind safely. Build the query with the sql tag, not by hand: it has no such limit.`,
  );
}

function isLight({ params }: SentQuery): boolean {
  const json = JSON.stringify(params);
  return new TextEncoder().encode(json).length <= MAX_BOUND_SIZE;
}

/**
 * Puts the values that `isWritten` picks into the text, and binds the others. By number, if
 * `isNumbered`: DuckDB 1 counts some `?` in another order than that of the text, as in
 * `DELETE … USING` or `COPY (…) TO ?`, and then uses one value in the place of another.
 */
function write(
  text: string,
  values: readonly PlacedValue[],
  isNumbered: boolean,
  isWritten: (value: PlainValue) => boolean,
): SentQuery {
  let sent = '';
  let end = 0;
  const params: SentQuery['params'][number][] = [];
  const replaced: { start: number; end: number; at: number }[] = [];
  // Apart from what is beside it: `LIMIT?` works, but `LIMIT5` is a name, and `'a''b'` one text.
  const space = (i: number) => (/[^\s(),]/.test(text[i] ?? '') ? ' ' : '');

  for (const { value, at } of values) {
    const isBound = at < 0 || !isWritten(value);
    if (isBound) params.push(boundOf(value));
    if (isBound && !isNumbered) continue;

    sent += text.slice(end, at);
    const start = sent.length;
    sent += space(at - 1);
    sent += isBound ? `$${params.length}` : literalOf(value, LOST_IN_QUOTES);
    sent += space(at + 1);
    replaced.push({ start, end: sent.length, at });
    end = at + 1;
  }

  return {
    text: sent + text.slice(end),
    params,
    indexInQuery(index) {
      const last = replaced.filter(({ start }) => start <= index).at(-1);
      if (!last) return index;
      return index < last.end ? last.at : last.at + 1 + index - last.end;
    },
  };
}

/** A value as DuckDB-WASM takes it as a parameter, which it sends as JSON. */
function boundOf(value: PlainValue): SentQuery['params'][number] {
  if (value instanceof Uint8Array)
    throw new TypeError(
      '[ngx-duckkit] DuckDB-WASM cannot bind bytes. Build the query with the sql tag, not by hand.',
    );
  if (typeof value !== 'bigint') return value;
  return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
}

/**
 * Which values are in comments, as when a line of a template is commented out: DuckDB does not
 * get those. And whether every `?` that DuckDB does get is one of the `places`.
 *
 * Throws for a value in quotes. DuckDB would not take one there, and once written into the text,
 * its own quotes could end those around it.
 */
function findPlaces(
  text: string,
  places: readonly number[],
): { ignored: Set<number>; isKnown: boolean } {
  const ignored = new Set<number>();
  let isKnown = !places.includes(-1);
  let i = 0;
  QUOTED.lastIndex = 0;
  for (let part = QUOTED.exec(text); part; part = QUOTED.exec(text)) {
    const start = part.index;
    if (part[0] === '/*') QUOTED.lastIndex = commentEnd(text, start);
    const end = QUOTED.lastIndex;

    const isValue = part[0] === '?';

    for (let at = places[i]; at !== undefined && at < end; at = places[++i]) {
      if (at < start || isValue) continue;
      if (!/^(--|\/\*)/.test(part[0]))
        throw new TypeError(
          `[ngx-duckkit] A value is in quotes: ${text.slice(start, Math.min(end, start + 80))}. Put all of the text into the value, or join it in SQL, as in '%' || \${text} || '%'. For a name, use sqlIdentifier().`,
        );
      ignored.add(i);
    }
    if (isValue) isKnown &&= places[i - 1] === start;
  }
  return { ignored, isKnown };
}

/** Where a block comment ends: they nest. */
function commentEnd(text: string, start: number): number {
  const edges = /\/\*|\*\//g;
  edges.lastIndex = start;
  let depth = 0;
  for (let edge = edges.exec(text); edge; edge = edges.exec(text)) {
    depth += edge[0] === '/*' ? 1 : -1;
    if (depth === 0) return edges.lastIndex;
  }
  return text.length;
}
