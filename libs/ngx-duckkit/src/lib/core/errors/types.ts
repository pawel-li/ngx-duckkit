import { DUCKKIT_ERROR_CODE } from './constants';

/** What went wrong: one of the {@link DUCKKIT_ERROR_CODE} values, which say what each means. */
export type DuckkitErrorCode =
  (typeof DUCKKIT_ERROR_CODE)[keyof typeof DUCKKIT_ERROR_CODE];
