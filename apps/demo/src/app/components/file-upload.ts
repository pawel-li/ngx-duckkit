import { Component } from '@angular/core';
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import { SchemaTree } from 'ngx-duckkit-schema-tree/ui';
import { FileUpload } from 'ngx-duckkit-upload/ui';

@Component({
  selector: 'app-upload',
  imports: [FileUpload, SchemaTree],
  template: `
    <dk-file-upload (imported)="schema.reload()" />
    <dk-schema-tree skipSingle [nodes]="schema.nodes()" />
  `,
})
export class Upload {
  readonly schema = databaseSchema();
}
