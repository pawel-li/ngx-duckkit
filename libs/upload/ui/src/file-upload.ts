import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  InjectionToken,
  Injector,
  LOCALE_ID,
  Provider,
  Signal,
  booleanAttribute,
  computed,
  inject,
  input,
  output,
  runInInjectionContext,
  signal,
} from '@angular/core';
import {
  DkDropzone,
  FileImport,
  FileImports,
  RejectedFile,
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
 * The words of the component. A count comes twice: as a number, to choose the plural, and as text,
 * written for Angular's `LOCALE_ID`.
 */
export interface FileUploadLabels {
  /** The button, and what it says while files are over the component. */
  readonly add: string;
  readonly drop: string;
  /** The text under the button. `types` is a list such as `.csv, .json`. */
  readonly hint: (types: string) => string;
  readonly waiting: string;
  readonly loading: string;
  readonly failed: string;
  /** How many rows a new table has. */
  readonly rows: (count: number, text: string) => string;
  /** For screen readers: the button that takes a file off the list. */
  readonly dismiss: (file: string) => string;
  /** Above the first rows that DuckDB could not read, each with its `rejectedRow`. */
  readonly rejectedRows: (count: number, text: string) => string;
  /** The `reason` is DuckDB's, in English. */
  readonly rejectedRow: (line: number, reason: string) => string;
  readonly moreRejectedRows: (count: number, text: string) => string;
  /** Why a file was not taken. */
  readonly wrongType: (file: string) => string;
  readonly tooLarge: (file: string) => string;
  readonly tooMany: (file: string) => string;
}

/**
 * Gives `<dk-file-upload>` words in another language. Labels that you leave out stay English. A function can
 * read signals and use `inject()`: the text on the page follows the signals.
 *
 * @example
 * ```ts
 * provideFileUploadLabels(() => (inject(Language).current() === 'pl' ? POLISH : {}));
 * ```
 */
export function provideFileUploadLabels(
  labels: Partial<FileUploadLabels> | (() => Partial<FileUploadLabels>),
): Provider {
  return {
    provide: LABELS,
    useFactory: () => {
      const injector = inject(Injector);
      return computed(() => ({
        ...ENGLISH,
        ...(typeof labels === 'function'
          ? runInInjectionContext(injector, labels)
          : labels),
      }));
    },
  };
}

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
      [accept]="activeImporter().accept"
      [maxSize]="maxSize()"
      [disabled]="disabled()"
      (dropped)="add($event)"
      (rejected)="rejected.set($event)"
    >
      <button
        #button
        type="button"
        data-slot="button"
        [class]="part('button')"
        [disabled]="disabled()"
        (click)="zone.open()"
      >
        {{ zone.dragging() ? labels().drop : labels().add }}
      </button>
      <div data-slot="hint" [class]="part('hint')">
        <ng-content>
          {{ labels().hint(activeImporter().accept.replaceAll(',', ', ')) }}
        </ng-content>
      </div>
    </div>

    <ul #list class="contents" aria-live="polite">
      @for (entry of activeImporter().imports(); track entry.id) {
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
                {{ labels().waiting }}
              }
              @case ('loading') {
                {{ labels().loading }}
              }
              @case ('done') {
                {{ count(labels().rows, entry.rowCount ?? 0) }}
              }
              @case ('error') {
                {{ labels().failed }}
              }
            }
          </span>
          @if (entry.status === 'done' || entry.status === 'error') {
            <button
              type="button"
              class="shrink-0 cursor-pointer rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              [attr.aria-label]="labels().dismiss(entry.file.name)"
              (click)="dismiss(entry.id, list, button)"
            >
              ×
            </button>
          }
          @if (entry.rejectedRows; as rows) {
            <div data-slot="rejected" [class]="part('rejected')">
              {{ count(labels().rejectedRows, rows.count) }}
              <ul class="list-disc ps-4">
                @for (row of rows.first.slice(0, 3); track row.line) {
                  <li [title]="row.text">
                    {{ labels().rejectedRow(row.line, row.reason) }}
                  </li>
                }
                @if (rows.count > 3) {
                  <li>
                    {{ count(labels().moreRejectedRows, rows.count - 3) }}
                  </li>
                }
              </ul>
            </div>
          }
          @if (entry.error; as error) {
            <span
              dir="auto"
              data-slot="error"
              [class]="part('error')"
              [textContent]="error.message"
            ></span>
          }
        </li>
      }
      @for (rejection of rejected(); track $index) {
        <li
          data-slot="error"
          [class]="part('error')"
          [textContent]="
            labels()[REASONS[rejection.reason]](rejection.file.name)
          "
        ></li>
      }
    </ul>
  `,
  host: { 'data-slot': 'file-upload', '[class]': 'root()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FileUpload {
  /** Makes the tables. Pass your own `fileImports()` to give it options or to see its list. */
  readonly importer = input<FileImports | undefined>(undefined);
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
  readonly #injector = inject(Injector);
  readonly #locale = inject(LOCALE_ID).replaceAll('_', '-');
  #defaultImporter: FileImports | undefined;
  protected readonly activeImporter = computed(
    () =>
      this.importer() ??
      (this.#defaultImporter ??= fileImports({ injector: this.#injector })),
  );
  protected readonly labels = inject(LABELS);
  protected readonly rejected = signal<readonly RejectedFile[]>([]);
  protected readonly root = computed(() =>
    twMerge('flex flex-col gap-2 text-sm text-foreground', this.userClass()),
  );
  protected readonly REASONS = REASONS;

  protected async add(files: readonly File[]): Promise<void> {
    this.rejected.set([]);
    const finished = await this.activeImporter().add(files);
    const imported = finished.filter((entry) => entry.status === 'done');
    // The tables are there also when this component is not any more.
    if (imported.length > 0 && !this.#destroyRef.destroyed)
      this.imported.emit(imported);
  }

  /** A label with a number in it. */
  protected count(
    label: (count: number, text: string) => string,
    count: number,
  ): string {
    return label(count, count.toLocaleString(this.#locale));
  }

  /** The button goes with its file, so the focus moves on, or the keyboard would lose its place. */
  protected dismiss(id: number, list: HTMLElement, add: HTMLElement): void {
    const buttons = Array.from(list.querySelectorAll('button'));
    const at = buttons.findIndex((it) => it === it.ownerDocument.activeElement);
    if (at >= 0) (buttons[at + 1] ?? buttons[at - 1] ?? add).focus();
    this.activeImporter().dismiss(id);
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

const ENGLISH: FileUploadLabels = {
  add: 'Add files',
  drop: 'Drop to add',
  hint: (types) => `${types}. Files stay in your browser.`,
  waiting: 'Waiting…',
  loading: 'Loading…',
  failed: 'Failed',
  rows: (count, text) => `${text} ${count === 1 ? 'row' : 'rows'}`,
  dismiss: (file) => `Dismiss ${file}`,
  rejectedRows: (count, text) =>
    `${text} ${count === 1 ? 'row was' : 'rows were'} left out:`,
  rejectedRow: (line, reason) => `Line ${line}: ${reason}`,
  moreRejectedRows: (_, text) => `and ${text} more`,
  wrongType: (file) => `${file}: this kind of file cannot be read.`,
  tooLarge: (file) => `${file}: this file is too large.`,
  tooMany: (file) => `${file}: only one file at a time.`,
};

const LABELS = new InjectionToken<Signal<FileUploadLabels>>(
  'FileUploadLabels',
  {
    factory: () => signal(ENGLISH),
  },
);

/** The label for each `RejectionReason`. */
const REASONS = {
  type: 'wrongType',
  size: 'tooLarge',
  count: 'tooMany',
} as const;
