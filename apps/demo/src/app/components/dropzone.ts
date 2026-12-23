import { Component, signal } from '@angular/core';
import {
  DkDropzone,
  RejectedFile,
  fileImports,
} from 'ngx-duckkit-upload';

@Component({
  selector: 'app-dropzone',
  imports: [DkDropzone],
  template: `
    <div
      dkDropzone
      #zone="dkDropzone"
      class="my-zone"
      [accept]="importer.accept"
      (dropped)="importer.add($event)"
      (rejected)="rejected.set($event)"
    >
      Drop files here, or
      <button type="button" (click)="zone.open()">
        choose them
      </button>
    </div>

    <ul>
      @for (entry of importer.imports(); track entry.id) {
        <li>
          {{ entry.file.name }}
          <b>{{ entry.error?.message ?? entry.status }}</b>
        </li>
      }
      @for (file of rejected(); track $index) {
        <li>
          {{ file.file.name }} <b>not taken: {{ file.reason }}</b>
        </li>
      }
    </ul>
  `,
  styles: `
    .my-zone {
      padding: 24px;
      border: 2px solid teal;
      text-align: center;
    }
    .my-zone[data-dragging] {
      background: teal;
      color: white;
    }
  `,
})
export class Dropzone {
  readonly importer = fileImports();
  readonly rejected = signal<readonly RejectedFile[]>([]);
}
