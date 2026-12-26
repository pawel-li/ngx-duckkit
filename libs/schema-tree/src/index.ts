// The headless schema tree. The styled component is in `ngx-duckkit-schema-tree/ui`.
export { databaseSchema } from './lib/database-schema';
export type {
  DatabaseSchema,
  DatabaseSchemaOptions,
  SchemaRunner,
} from './lib/database-schema';
export { skipSingleParents, toSchemaTree } from './lib/schema-nodes';
export { DkTree, DkTreeItem } from './lib/tree';
export type { SchemaTreeItem } from './lib/tree-items';
export type {
  SchemaCompletion,
  SchemaNode,
  SchemaNodeKind,
  SchemaRow,
} from './lib/types';
