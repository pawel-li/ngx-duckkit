import { ApplicationConfig, Component, effect, signal } from '@angular/core';
import { provideDuckDB, selfHostedBundles } from 'ngx-duckkit';
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import { SchemaTree } from 'ngx-duckkit-schema-tree/ui';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { FileUpload } from 'ngx-duckkit-upload/ui';
// Not from the package: build-app.mjs copies it here with `ng generate ngx-duckkit:copy`.
import { SqlEditor } from './app/ui/sql-editor';

@Component({
  selector: 'app-root',
  imports: [FileUpload, SchemaTree, SqlEditor],
  template: `
    <dk-file-upload [maxSize]="1000" (imported)="schema.reload()" />
    <dk-schema-tree filterable [nodes]="schema.nodes()" />
    <dk-sql-editor
      [(value)]="text"
      [completion]="schema.completion()"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />
    <button type="button" (click)="runner.cancel()">Cancel</button>
    <pre data-testid="rows">{{ rows() }}</pre>
    <p data-testid="limited">{{ runner.limited() }}</p>
  `,
})
export class Components {
  readonly text = signal('');
  readonly schema = databaseSchema();
  readonly runner = sqlRunner({ limit: () => 3 });

  constructor() {
    effect(() => {
      if (this.runner.rows.status() === 'resolved') this.schema.reload();
    });
  }

  rows(): string {
    const { rows } = this.runner;
    return rows.hasValue() ? JSON.stringify(rows.value()) : '';
  }
}

export const componentsConfig: ApplicationConfig = {
  providers: [provideDuckDB({ bundles: selfHostedBundles() })],
};
