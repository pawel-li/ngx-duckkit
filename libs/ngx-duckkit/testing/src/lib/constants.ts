/**
 * Text that may hold more than one statement, copied from the core: when one fails, DuckDB keeps what
 * those before it wrote.
 */
export const SEVERAL = /;\s*\S/;
