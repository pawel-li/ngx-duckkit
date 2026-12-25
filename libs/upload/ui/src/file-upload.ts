import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  booleanAttribute,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  DkDropzone,
  FileImport,
  FileImports,
  RejectedFile,
  RejectionReason,
  fileImports,
} from 'ngx-duckkit-upload';
import { twMerge } from 'tailwind-merge';

/** The parts of the component that `classes` can restyle. */
export type FileUploadPart =
  | 'dropzone'
  | 'button'
  | 'hint'
  | 'item'
  | 'rejected'
  | 'error';

/**
 * A place to drop files, which become DuckDB tables. Content replaces the text in it.
 *
 * Restyle it with your theme's colors, with `class` and `classes`, or by copying this file into
 * your app: `ng generate ngx-duckkit:copy upload`.
 */
@Component({
  selector: 'dk-file-upload',
  imports: [DkDropzone],
  template: `
    <div
      dkDropzone
      #zone="dkDropzone"
      data-slot="dropzone"
      [class]="part('dropzone')"
      [accept]="importer().accept"
      [maxSize]="maxSize()"
      [disabled]="disabled()"
      (dropped)="add($event)"
      (rejected)="rejected.set($event)"
    >
      <button
        type="button"
        data-slot="button"
        [class]="part('button')"
        [disabled]="disabled()"
        (click)="zone.open()"
      >
        {{ zone.dragging() ? 'Drop to add' : 'Add files' }}
      </button>
      <div data-slot="hint" [class]="part('hint')">
        <ng-content>
          {{ importer().accept.replaceAll(',', ', ') }}. Files stay in your
          browser.
        </ng-content>
      </div>
    </div>

    <ul class="contents" aria-live="polite">
      @for (entry of importer().imports(); track entry.id) {
        <li
          data-slot="item"
          [class]="part('item')"
          [attr.data-status]="entry.status"
        >
          <span class="truncate" [title]="entry.file.name">
            {{ entry.table ?? entry.file.name }}
          </span>
          <span class="ms-auto shrink-0 text-muted-foreground">
            @switch (entry.status) {
              @case ('waiting') {
                Waiting…
              }
              @case ('loading') {
                Loading…
              }
              @case ('done') {
                {{ entry.rowCount?.toLocaleString() }}
                {{ entry.rowCount === 1 ? 'row' : 'rows' }}
              }
              @case ('error') {
                Failed
              }
            }
          </span>
          @if (entry.status === 'done' || entry.status === 'error') {
            <button
              type="button"
              class="shrink-0 cursor-pointer rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              [attr.aria-label]="'Dismiss ' + entry.file.name"
              (click)="importer().dismiss(entry.id)"
            >
              ×
            </button>
          }
          @if (entry.rejectedRows; as rows) {
            <div data-slot="rejected" [class]="part('rejected')">
              {{ rows.count.toLocaleString() }}
              {{ rows.count === 1 ? 'row was' : 'rows were' }} left out:
              <ul class="list-disc ps-4">
                @for (row of rows.first.slice(0, 3); track row.line) {
                  <li [title]="row.text">
                    Line {{ row.line }}: {{ row.reason }}
                  </li>
                }
                @if (rows.count > 3) {
                  <li>and {{ (rows.count - 3).toLocaleString() }} more</li>
                }
              </ul>
            </div>
          }
          @if (entry.error; as error) {
            <span data-slot="error" [class]="part('error')">
              {{ error.message }}
            </span>
          }
        </li>
      }
      @for (rejection of rejected(); track $index) {
        <li data-slot="error" [class]="part('error')">
          {{ rejection.file.name }}: {{ REASONS[rejection.reason] }}
        </li>
      }
    </ul>
  `,
  host: { 'data-slot': 'file-upload', '[class]': 'root()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FileUpload {
  /** Makes the tables. Pass your own `fileImports()` to give it options or to see its list. */
  readonly importer = input<FileImports>(fileImports());
  /** The largest file to take, in bytes. */
  readonly maxSize = input(Infinity);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Classes for the component itself. They win over the ones here. */
  readonly userClass = input('', { alias: 'class' });
  /** Classes for its parts, which win over the ones here. */
  readonly classes = input<Partial<Record<FileUploadPart, string>>>({});

  /** Files that became tables: the moment to reload a list of tables. */
  readonly imported = output<readonly FileImport[]>();

  readonly #destroyRef = inject(DestroyRef);
  protected readonly rejected = signal<readonly RejectedFile[]>([]);
  protected readonly root = computed(() =>
    twMerge('flex flex-col gap-2 text-sm text-foreground', this.userClass()),
  );
  protected readonly REASONS = REASONS;

  protected async add(files: readonly File[]): Promise<void> {
    this.rejected.set([]);
    const finished = await this.importer().add(files);
    const imported = finished.filter((entry) => entry.status === 'done');
    // The tables are there also when this component is not any more.
    if (imported.length > 0 && !this.#destroyRef.destroyed)
      this.imported.emit(imported);
  }

  protected part(part: FileUploadPart): string {
    return twMerge(STYLES[part], this.classes()[part]);
  }
}

const STYLES: Record<FileUploadPart, string> = {
  dropzone:
    'flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border px-4 py-5 text-center transition-colors data-dragging:border-primary data-dragging:bg-primary/10',
  button:
    'inline-flex cursor-pointer items-center rounded-md border border-border bg-background px-3 py-1.5 font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50',
  hint: 'text-xs text-muted-foreground',
  item: 'flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs',
  rejected: 'w-full text-xs text-muted-foreground',
  error: 'w-full text-xs whitespace-pre-wrap text-destructive',
};

const REASONS: Record<RejectionReason, string> = {
  type: 'this kind of file cannot be read.',
  size: 'this file is too large.',
  count: 'only one file at a time.',
};
