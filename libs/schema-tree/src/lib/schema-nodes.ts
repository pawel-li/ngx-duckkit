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
 * The names to suggest in an editor, as SQL needs them. Tables in `temp.main` and the current
 * database's `main` schema go by their own name (`temp` wins, matching DuckDB), others are under
 * their schema's, and those outside the current database under its name.
 */
export function toCompletion(
  nodes: readonly SchemaNode[],
  current: string | undefined,
): SchemaCompletion {
  const here = nodes.find(({ name }) => name === current);
  const temp =
    current === 'temp' ? undefined : nodes.find(({ name }) => name === 'temp');
  const others = nodes.filter((node) => node !== here);
  return toNames([
    ...(temp ? databaseNames(temp) : []),
    ...(here ? databaseNames(here) : []),
    ...others.map((node) => [node.name, toNames(databaseNames(node))] as const),
  ]);
}

type Name = readonly [string, SchemaCompletion | readonly string[]];

/** Tables come first, as DuckDB looks for them before schemas. */
function databaseNames({ children: schemas }: SchemaNode): Name[] {
  const tables = (schema: SchemaNode) =>
    schema.children.map(
      ({ name, children }): Name => [name, children.map((c) => c.name)],
    );
  const isMain = ({ name }: SchemaNode) => name === 'main';
  return [
    ...schemas.filter(isMain).flatMap(tables),
    ...schemas
      .filter((schema) => !isMain(schema))
      .map((schema): Name => [schema.name, toNames(tables(schema))]),
  ];
}

/** Of names that are the same, the first wins. A map, as a table can be called `__proto__`. */
function toNames(names: readonly Name[]): SchemaCompletion {
  const first = new Map<string, Name[1]>();
  for (const [name, value] of names) {
    if (!first.has(key(name))) first.set(key(name), value);
  }
  return Object.fromEntries(first);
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
