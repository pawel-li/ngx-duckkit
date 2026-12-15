// Standard Schemas shaped like those of real libraries, so tests need none of them installed.
import {
  StandardSchemaV1,
  StandardSchemaV1Issue,
  StandardSchemaV1Result,
} from '../lib/core/schema/types';

type Validate<T> = (
  value: unknown,
) => StandardSchemaV1Result<T> | Promise<StandardSchemaV1Result<T>>;

/** A Standard Schema built the way Valibot builds them: a plain object with no `parse` method. */
export function plainStandardSchema<T>(
  validate: Validate<T>,
): StandardSchemaV1<unknown, T> {
  return { '~standard': { version: 1, vendor: 'plain', validate } };
}

/** What a {@link callableStandardSchema} returns for a bad value, as ArkType returns its errors. */
export class SchemaErrors {
  constructor(readonly issues: readonly StandardSchemaV1Issue[]) {}
}

/**
 * A Standard Schema built the way ArkType builds them: a function that returns the value, or
 * its errors rather than throwing them, with `~standard` on it.
 */
export function callableStandardSchema<T>(
  validate: (value: unknown) => StandardSchemaV1Result<T>,
): ((value: unknown) => T | SchemaErrors) & StandardSchemaV1<unknown, T> {
  const call = (value: unknown): T | SchemaErrors => {
    const result = validate(value);
    return result.issues ? new SchemaErrors(result.issues) : result.value;
  };
  return Object.assign(call, {
    '~standard': { version: 1, vendor: 'callable', validate } as const,
  });
}
