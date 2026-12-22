import type { FileUploadPart } from 'ngx-duckkit-upload/ui';
import type { SchemaTreePart } from 'ngx-duckkit-schema-tree/ui';
import type { SqlEditorPart } from 'ngx-duckkit-sql-editor/ui';

/**
 * One way to style the workbench. The colors and the radius come from the CSS variables that
 * `theme` sets, in styles.css; the rest is classes for parts of the components.
 */
export interface Look {
  readonly id: string;
  readonly name: string;
  /** Classes for the page, which set the theme's variables. */
  readonly theme: string;
  readonly editor?: Partial<Record<SqlEditorPart, string>>;
  readonly tree?: Partial<Record<SchemaTreePart, string>>;
  readonly upload?: Partial<Record<FileUploadPart, string>>;
}

export const LOOKS: readonly Look[] = [
  { id: 'light', name: 'Light', theme: '' },
  { id: 'dark', name: 'Dark', theme: 'dark' },
  {
    id: 'terminal',
    name: 'Terminal',
    theme: 'dark theme-terminal font-mono',
    editor: {
      run: 'border border-primary bg-transparent text-primary uppercase hover:bg-primary hover:text-primary-foreground',
      toolbar: 'bg-transparent',
    },
    tree: { item: 'h-6' },
    upload: { dropzone: 'border border-dotted' },
  },
  {
    id: 'paper',
    name: 'Paper',
    theme: 'theme-paper',
    editor: { run: 'rounded-full px-4', editor: 'text-base leading-7' },
    tree: { item: 'h-8 rounded-full', name: 'font-serif text-base' },
    upload: { button: 'rounded-full', dropzone: 'border-solid bg-muted/50' },
  },
  {
    id: 'brutal',
    name: 'Brutal',
    theme: 'theme-brutal',
    editor: {
      run: 'border-2 border-foreground font-bold shadow-[3px_3px_0_var(--foreground)] active:translate-0.5 active:shadow-none',
      toolbar: 'border-b-2 bg-accent',
    },
    tree: { item: 'aria-selected:font-bold' },
    upload: {
      dropzone: 'border-solid border-foreground bg-accent',
      button: 'border-2 border-foreground font-bold',
    },
  },
];
