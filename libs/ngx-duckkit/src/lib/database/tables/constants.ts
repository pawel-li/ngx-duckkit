/**
 * For how long the start of a file is looked at before DuckDB downloads it, in milliseconds. The
 * table of a slower server waits no longer than this, and is created without the look.
 */
export const LOOK_LIMIT = 3000;

/**
 * The types that DuckDB takes for a column whose values have nothing in common, or for one of a JSON
 * file without values: `"NULL"` from DuckDB 2 on, and `JSON` before.
 */
export const TEXT_TYPE = /^(?:VARCHAR|JSON|"NULL")(?:\[\])*$/;
export const INTEGER_TYPE = /^U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?$/;
/** Has room for any BIGINT, and for the decimals that a column of whole numbers must not have. */
export const WIDE_NUMBER = 'DECIMAL(38, 10)';
