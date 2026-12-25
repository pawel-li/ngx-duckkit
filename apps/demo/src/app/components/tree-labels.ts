import { Component } from '@angular/core';
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import {
  SchemaTree,
  SchemaTreeLabels,
  provideSchemaTreeLabels,
} from 'ngx-duckkit-schema-tree/ui';

// #region docs
const POLISH: SchemaTreeLabels = {
  label: 'Tabele',
  filter: 'Szukaj tabel i kolumn',
  noMatch: (filter) => `Nic nie pasuje do „${filter}”.`,
  empty: 'Nie ma jeszcze tabel.',
  rowCount: (count) => count.toLocaleString('pl'),
};

@Component({
  selector: 'app-tree-labels',
  imports: [SchemaTree],
  // For the whole app, put it in app.config.ts.
  providers: [provideSchemaTreeLabels(POLISH)],
  template: `
    <dk-schema-tree lang="pl" filterable [nodes]="schema.nodes()" />
  `,
})
export class TreeLabels {
  readonly schema = databaseSchema();
}
// #endregion docs
