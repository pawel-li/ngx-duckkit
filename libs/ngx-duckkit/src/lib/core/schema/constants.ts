/** Marks `SqlRowValidationError` across copies of the library so {@link isSqlRowValidationError} works without `instanceof`. */
export const SQL_ROW_VALIDATION_ERROR = Symbol.for(
  'ngx-duckkit.sql-row-validation-error',
);
