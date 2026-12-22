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
