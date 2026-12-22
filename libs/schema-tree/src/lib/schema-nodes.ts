import { SchemaCompletion, SchemaNode, SchemaRow } from './types';

/** A node whose children are still being added. */
type OpenNode = SchemaNode & { readonly children: OpenNode[] };

/** Builds the tree, database → schema → table → column, from rows in display order. */
export function toSchemaTree(rows: readonly SchemaRow[]): SchemaNode[] {
  const databases: OpenNode[] = [];
  for (const row of rows) {
    const database = childOf(databases, undefined, {
      kind: 'database',
      name: row.database,
    });
    const schema = childOf(database.children, database, {
      kind: 'schema',
      name: row.schema,
    });
    const table = childOf(schema.children, schema, {
      kind: row.kind,
      name: row.table,
      ...(row.row_count === null ? {} : { rowCount: row.row_count }),
    });
    if (row.column === null) continue;
    childOf(table.children, table, {
      kind: 'column',
      name: row.column,
      dataType: row.data_type ?? undefined,
      nullable: row.nullable ?? undefined,
    });
  }
  return databases;
}

/** Leaves out a level that says nothing: the only database, then its only schema. */
export function skipSingleParents(
  nodes: readonly SchemaNode[],
): readonly SchemaNode[] {
  const [only, ...others] = nodes;
  const skip =
    only &&
    others.length === 0 &&
    (only.kind === 'database' || only.kind === 'schema');
  return skip ? skipSingleParents(only.children) : nodes;
}

/**
 * The names to suggest in an editor. Tables in a `main` schema go by their own name; those in
 * other schemas also need the schema's.
 */
export function toCompletion(nodes: readonly SchemaNode[]): SchemaCompletion {
  const completion: Record<string, SchemaCompletion | readonly string[]> = {};
  const schemas = nodes.flatMap((database) => database.children);
  for (const schema of schemas) {
    const tables = Object.fromEntries(
      schema.children.map((table) => [
        key(table.name),
        table.children.map((column) => column.name),
      ]),
    );
    if (schema.name === 'main') Object.assign(completion, tables);
    // A table with the schema's name wins, as DuckDB looks for tables first.
    else completion[key(schema.name)] ??= tables;
  }
  return completion;
}

/** Editors read a dot as the next level, unless a backslash comes before it. */
function key(name: string): string {
  return name.replaceAll('.', '\\.');
}

/** The child with this name, added after the others if there is none yet. */
function childOf(
  siblings: OpenNode[],
  parent: OpenNode | undefined,
  child: Omit<SchemaNode, 'id' | 'path' | 'children'>,
): OpenNode {
  // Rows are in order, so only the last one can match.
  const last = siblings.at(-1);
  if (last?.name === child.name) return last;
  const path: SchemaNode['path'] = parent
    ? [...parent.path, child.name]
    : [child.name];
  const node: OpenNode = {
    ...child,
    id: JSON.stringify(path),
    path,
    children: [],
  };
  siblings.push(node);
  return node;
}
