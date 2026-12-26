import { skipSingleParents, toCompletion, toSchemaTree } from './schema-nodes';
import { filterNodes } from './tree-items';
import { SchemaRow } from './types';

const row = (
  database: string,
  schema: string,
  table: string,
  column: string | null = 'id',
): SchemaRow => ({
  database,
  schema,
  table,
  kind: 'table',
  row_count: 0,
  column,
  data_type: 'INTEGER',
  nullable: true,
});

describe('toSchemaTree', () => {
  it('keeps things with the same name apart when their parents differ', () => {
    const tree = toSchemaTree([row('a', 'main', 't'), row('b', 'main', 't')]);
    expect(tree.map((database) => database.name)).toEqual(['a', 'b']);
    expect(tree[0].children[0].id).not.toBe(tree[1].children[0].id);
  });

  it('keeps ids apart when names contain dots', () => {
    const [a] = toSchemaTree([row('a', 'b.c', 'd')]);
    const [b] = toSchemaTree([row('a', 'b', 'c.d')]);
    expect(a.children[0].children[0].id).not.toBe(b.children[0].children[0].id);
  });

  it('takes a table without columns', () => {
    const [database] = toSchemaTree([row('a', 'main', 't', null)]);
    expect(database.children[0].children[0].children).toEqual([]);
  });
});

describe('skipSingleParents', () => {
  it('leaves out the only database and its only schema', () => {
    const tree = toSchemaTree([row('a', 'main', 't'), row('a', 'main', 'u')]);
    expect(skipSingleParents(tree).map((n) => n.name)).toEqual(['t', 'u']);
  });
  it('keeps schemas when there are two', () => {
    const tree = toSchemaTree([row('a', 'main', 't'), row('a', 'raw', 'u')]);
    expect(skipSingleParents(tree).map((n) => n.name)).toEqual(['main', 'raw']);
  });
  it('never leaves out a table, nor breaks on nothing', () => {
    const tree = toSchemaTree([row('a', 'main', 't')]);
    expect(skipSingleParents(tree).map((n) => n.name)).toEqual(['t']);
    expect(skipSingleParents([])).toEqual([]);
  });
});

describe('toCompletion', () => {
  it('lets a table win over a schema with its name', () => {
    const tree = toSchemaTree([row('a', 'main', 'raw'), row('a', 'raw', 'u')]);
    expect(toCompletion(tree, 'a')).toEqual({ raw: ['id'] });
  });

  it('puts the tables of other databases under the name of theirs', () => {
    const tree = toSchemaTree([
      row('far', 'main', 't'),
      row('far', 'raw', 'u'),
      row('here', 'main', 't', 'other'),
    ]);
    expect(toCompletion(tree, 'here')).toEqual({
      t: ['other'],
      far: { t: ['id'], raw: { u: ['id'] } },
    });
  });

  it('takes names that every object has', () => {
    const tree = toSchemaTree([
      row('a', 'constructor', 't'),
      row('a', 'main', '__proto__'),
    ]);
    expect(Object.entries(toCompletion(tree, 'a'))).toEqual([
      ['__proto__', ['id']],
      ['constructor', { t: ['id'] }],
    ]);
  });

  it('nests every database under its own name when current is undefined', () => {
    const tree = toSchemaTree([
      row('one', 'main', 'a'),
      row('two', 'raw', 'b'),
    ]);
    expect(toCompletion(tree, undefined)).toEqual({
      one: { a: ['id'] },
      two: { raw: { b: ['id'] } },
    });
  });

  it('escapes dots in schema and table names', () => {
    const tree = toSchemaTree([row('db', 'a.b', 'c.d', 'e')]);
    expect(toCompletion(tree, 'db')).toEqual({
      'a\\.b': { 'c\\.d': ['e'] },
    });
  });

  it('exposes temp.main tables at top level with precedence over current.main and under temp', () => {
    const tree = toSchemaTree([
      row('memory', 'main', 'shared', 'mem_col'),
      row('memory', 'main', 'perm', 'id'),
      row('temp', 'main', 'shared', 'tmp_col'),
      row('temp', 'main', 'scratch', 'val'),
    ]);
    expect(toCompletion(tree, 'memory')).toEqual({
      shared: ['tmp_col'],
      scratch: ['val'],
      perm: ['id'],
      temp: { shared: ['tmp_col'], scratch: ['val'] },
    });
  });
});

describe('filterNodes', () => {
  const tree = toSchemaTree([
    row('db', 'main', 'orders', 'amount'),
    row('db', 'main', 'orders', 'region'),
    row('db', 'main', 'users', 'name'),
  ]);
  const tables = (text: string) =>
    filterNodes(tree, text).nodes[0]?.children[0].children.map((table) => [
      table.name,
      table.children.map((column) => column.name),
    ]);

  it('keeps a table that matches with all its columns, ignoring case', () => {
    expect(tables('ORDER')).toEqual([['orders', ['amount', 'region']]]);
  });
  it('keeps only the columns that match, and opens the way to them', () => {
    expect(tables('regi')).toEqual([['orders', ['region']]]);
    expect(filterNodes(tree, 'regi').leads.size).toBe(3);
  });
  it('finds nothing, or everything for blank text', () => {
    expect(filterNodes(tree, 'zzz').nodes).toEqual([]);
    expect(filterNodes(tree, '  ').nodes).toBe(tree);
  });
});
