import {
  DOCUMENT,
  Directive,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RejectedFile, checkFiles } from './check-files';

/**
 * Lets people drop files on an element, or pick them with `open()`. It has no look of its own:
 * while files are over it, the element has a `data-dragging` attribute.
 *
 * @example
 * ```html
 * <div dkDropzone #zone="dkDropzone" accept=".csv" (dropped)="add($event)">
 *   <button type="button" (click)="zone.open()">Choose files</button>
 * </div>
 * ```
 */
@Directive({
  selector: '[dkDropzone]',
  exportAs: 'dkDropzone',
  host: {
    '[attr.data-dragging]': 'dragging() ? "" : null',
    '(dragenter)': 'onDragOver($event)',
    '(dragover)': 'onDragOver($event)',
    '(dragleave)': 'onDragLeave($event)',
    '(drop)': 'onDrop($event)',
  },
})
export class DkDropzone {
  /** As for `<input type="file">`: `.csv,.parquet`, `image/*`. Anything when empty. */
  readonly accept = input('');
  readonly multiple = input(true, { transform: booleanAttribute });
  /** The largest file to take, in bytes. */
  readonly maxSize = input(Infinity);
  readonly disabled = input(false, { transform: booleanAttribute });

  /** The files that follow the rules. Not emitted when there are none. */
  readonly dropped = output<readonly File[]>();
  /** The files that do not, with the reason. */
  readonly rejected = output<readonly RejectedFile[]>();

  readonly #dragging = signal(false);
  /** Whether files are being dragged over the element. */
  readonly dragging = computed(() => !this.disabled() && this.#dragging());

  readonly #document = inject(DOCUMENT);

  constructor() {
    effect(() => {
      if (this.disabled()) this.#dragging.set(false);
    });
  }

  /** Opens the browser's file picker. Call it from a click or a key press, or it stays closed. */
  open(): void {
    if (this.disabled()) return;
    // Made each time, so that picking the same file twice works.
    const picker = this.#document.createElement('input');
    picker.type = 'file';
    picker.accept = this.accept();
    picker.multiple = this.multiple();
    picker.addEventListener('change', () => {
      if (!this.disabled()) this.#take(picker.files);
    });
    picker.click();
  }

  protected onDragOver(event: DragEvent): void {
    // Text or a link being dragged is not for us.
    if (!event.dataTransfer?.types.includes('Files')) return;
    // Without this the browser opens the file in place of the page, also while disabled.
    event.preventDefault();
    event.dataTransfer.dropEffect = this.disabled() ? 'none' : 'copy';
    this.#dragging.set(!this.disabled());
  }

  protected onDragLeave(event: DragEvent): void {
    // It also fires when the pointer moves onto an element inside.
    const zone = event.currentTarget as Element;
    if (!zone.contains(event.relatedTarget as Node | null)) {
      this.#dragging.set(false);
    }
  }

  protected onDrop(event: DragEvent): void {
    this.#dragging.set(false);
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (this.disabled()) return;
    this.#take(event.dataTransfer.files);
  }

  #take(files: FileList | null): void {
    const { accepted, rejected } = checkFiles(Array.from(files ?? []), {
      accept: this.accept(),
      maxSize: this.maxSize(),
      multiple: this.multiple(),
    });
    if (accepted.length > 0) this.dropped.emit(accepted);
    if (rejected.length > 0) this.rejected.emit(rejected);
  }
}
