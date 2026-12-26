/** Line comments, strings, quoted names, dollar quotes, and block-comment starts, copied from the core. */
export const OPAQUE =
  /--[^\n\r]*|\/\*|\be'(?:[^'\\]|''|\\[\s\S])*(?:'|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)|(?<![\w$])\$(\w*)\$[\s\S]*?(?:\$\1\$|$)/gi;

/**
 * Masked text that holds more than one statement, copied from the core: when one fails, DuckDB
 * keeps what those before it wrote.
 */
export const SEVERAL = /;\s*\S/;
