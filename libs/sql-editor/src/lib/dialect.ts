import { PostgreSQL, SQLDialect } from '@codemirror/lang-sql';

// From duckdb_keywords(): the words DuckDB reserves, and the others that shape a statement. The
// rest, such as `name` and `year`, are more often a column.
const KEYWORDS =
  'all analyze and anti any array as asc asof attach authorization begin between both by call case cast check checkpoint collate column columns comment commit constraint copy create cross cube current default deferrable delete desc describe detach distinct do drop else end escape except exclude execute exists explain export extension fetch filter first following for foreign from full function generated glob group grouping having if ignore ilike import in index inner insert install intersect into is isnull join key lambda last lateral leading left like limit load macro map match materialized merge natural not notnull nulls offset on only or order outer over overlaps partition persistent pivot placing positional pragma preceding prepare primary qualify range recursive references rename replace reset respect returning right rollback rollup row rows sample schema select semi sequence set sets show similar some summarize symmetric table tablesample temp temporary then ties to trailing transaction trigger truncate try_cast unbounded union unique unpack unpivot update use using vacuum values variable verbose view when where window with within';

/** The words that DuckDB takes as a name only in quotes, from its `duckdb_keywords()`. */
export const RESERVED: ReadonlySet<string> = new Set(
  'all analyse analyze and anti any array as asc asof asymmetric at authorization binary both by case cast check collate collation column columns concurrently constraint create cross default deferrable desc describe distinct do else end except false fetch for foreign freeze from full generated glob group having ilike in initially inner intersect into is isnull join lambda lateral leading left like limit map natural not notnull null offset on only or order outer overlaps pivot pivot_longer pivot_wider placing positional primary qualify references returning right select semi show similar some struct summarize symmetric table tablesample then to trailing true try_cast union unique unpack unpivot using variadic verbose when where window with'.split(
    ' ',
  ),
);

const TYPES =
  'bigint bignum bit blob boolean bool bytea char date datetime decimal double enum float hugeint int integer interval json list long numeric real short smallint string struct text time timestamp timestamptz timetz tinyint ubigint uhugeint uinteger usmallint utinyint uuid varchar';

/** DuckDB's SQL for CodeMirror: PostgreSQL's rules, with DuckDB's own words. */
export const duckdbDialect = SQLDialect.define({
  ...PostgreSQL.spec,
  caseInsensitiveIdentifiers: true,
  doubleDollarQuotedStrings: true,
  keywords: KEYWORDS,
  types: TYPES,
});
