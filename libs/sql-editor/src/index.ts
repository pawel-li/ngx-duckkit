// The headless SQL editor. The styled component is in `ngx-duckkit-sql-editor/ui`.
export { DkEditor } from './lib/editor';
export { duckdbDialect } from './lib/dialect';
export { sqlRunner } from './lib/runner';
export type { SqlRunner, SqlRunnerOptions } from './lib/runner';
export type { SqlCompletion, SqlEditorError, SqlRunRequest } from './lib/types';
