import { Tree } from '@angular-devkit/schematics';
import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const COLLECTION = join(
  process.cwd(),
  'libs/ngx-duckkit/schematics/collection.json',
);
const OPTIONS = { name: 'upload', path: 'src/app/ui' };

describe('ng generate ngx-duckkit:copy', () => {
  let app: UnitTestTree;
  const copy = (options: object = OPTIONS) =>
    new SchematicTestRunner('ngx-duckkit', COLLECTION).runSchematic(
      'copy',
      options,
      app,
    );

  beforeEach(() => {
    app = new UnitTestTree(Tree.empty());
    app.create('node_modules/ngx-duckkit-upload/source/file-upload.ts', 'new');
  });

  it("puts the component's source in the app", async () => {
    const result = await copy();

    expect(result.readText('src/app/ui/file-upload.ts')).toBe('new');
  });

  it('keeps a copy that the app has already', async () => {
    app.create('src/app/ui/file-upload.ts', 'edited');

    await expect(copy()).rejects.toThrow('already exist');
    expect(app.readText('src/app/ui/file-upload.ts')).toBe('edited');
  });

  it('says which package to install when it is missing', async () => {
    await expect(copy({ ...OPTIONS, name: 'sql-editor' })).rejects.toThrow(
      'npm install ngx-duckkit-sql-editor',
    );
  });

  it('refuses a component that does not exist', async () => {
    await expect(copy({ ...OPTIONS, name: 'chart' })).rejects.toThrow();
  });
});
