/**
 * Marks queries built by this library, so the `sql` tag can nest them and {@link toSqlQuery} can
 * return them as they are. It is a registered symbol so that two copies of the library in one
 * page, as micro-frontends may load, recognise each other's queries. JSON cannot carry a symbol,
 * so data from outside the page can never pass for a query.
 */
export const SQL_QUERY: unique symbol = Symbol.for('ngx-duckkit.SqlQuery');

/**
 * What the `sql` tag writes for an empty array: a list with no rows, so `x IN` it is false and
 * `x NOT IN` it is true, as for any empty set.
 */
export const EMPTY_LIST = '(SELECT NULL WHERE false)';

/**
 * Where a query keeps the places of its values, for {@link toSentQuery}. Registered too, so that
 * a query which another copy of the library built keeps them.
 */
export const SQL_PLACES: unique symbol = Symbol.for('ngx-duckkit.SqlPlaces');

/**
 * How many bytes of values are bound at most, as JSON. DuckDB-WASM puts them on the stack of
 * WebAssembly, which is 1 MB. More than that write over the memory of DuckDB, and every query
 * after that fails. DuckDB itself needs up to 600 KB there, for the deepest expressions it takes.
 */
export const MAX_BOUND_SIZE = 400_000;

/**
 * How many values are bound at most. Each is an argument of a call, for which JavaScript has
 * little room: from some 50,000 on, one can fail.
 */
export const MAX_BOUND_VALUES = 10_000;

/**
 * The quotes and comments in a text, as DuckDB reads them, each to its end or that of the text.
 * Of a block comment it is the start only, as those nest. It finds names too, as an `e` or a `$`
 * at the end of one starts no quotes, and each `?` that is in none of these.
 */
export const QUOTED =
  /--[^\n\r]*|\/\*|[eE]'(?:[^'\\]+|\\[^]|'')*'?|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|'[^']*'?|"[^"]*"?|\$([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$[^]*?(?:\$\1\$|$)|\?/g;

/**
 * What a text in quotes may not keep: it ends at a NUL, and DuckDB makes some hard spaces plain
 * ones when a comment before it has an apostrophe.
 */
export const LOST_IN_QUOTES =
  /[\0\u00a0\u2000-\u200b\u202f\u205f\u2060\u3000\ufeff]/;
