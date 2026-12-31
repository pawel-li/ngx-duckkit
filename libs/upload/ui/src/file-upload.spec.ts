import {
  Component,
  Injectable,
  LOCALE_ID,
  effect,
  inject,
  signal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import axe from 'axe-core';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { FileImport, fileImports } from 'ngx-duckkit-upload';
import { provideDuckDBStub } from 'ngx-duckkit/testing';
import {
  FileUpload,
  FileUploadLabels,
  provideFileUploadLabels,
} from './file-upload';

@Component({
  imports: [FileUpload],
  template: `<dk-file-upload
    class="gap-8"
    [maxSize]="100"
    (imported)="imported.push($event)"
  />`,
})
class Host {
  readonly imported: (readonly FileImport[])[] = [];
}

/** jsdom does not draw, so the contrast of colors is checked in e2e. */
const NO_COLORS = { rules: { 'color-contrast': { enabled: false } } };

describe('FileUpload', () => {
  let fixture: ComponentFixture<Host>;
  beforeEach(async () => {
    const { db } = nodeDuckDB(await startBlockingDuckDB());
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
    fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
  });

  const text = () => fixture.nativeElement.textContent.replace(/\s+/g, ' ');
  /** The messages as they are, since their style shows white space. */
  const errors = () =>
    Array.from<HTMLElement, string | null>(
      fixture.nativeElement.querySelectorAll('[data-slot=error]'),
      (it) => it.textContent,
    );
  const drop = async (...files: File[]) => {
    const event = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { types: ['Files'], files },
    });
    fixture.nativeElement
      .querySelector('[data-slot=dropzone]')
      .dispatchEvent(event);
    await vi.waitUntil(
      () => !/Waiting|Loading/.test((fixture.detectChanges(), text())),
      // The first file waits for DuckDB, which takes a while on a busy machine.
      { timeout: 4000 },
    );
  };

  it('turns a dropped file into a table, and tells the app once it is there', async () => {
    await drop(new File(['id\n1\n2\n'], 'my ducks.csv'));
    expect(text()).toContain('my_ducks 2 rows');
    const { imported } = fixture.componentInstance;
    expect(imported.map((files) => files.map((f) => f.table))).toEqual([
      ['my_ducks'],
    ]);
    expect(await TestBed.inject(DuckDB).query(sql`FROM my_ducks`)).toHaveLength(
      2,
    );
  });

  it('says what went wrong, and does not call it imported', async () => {
    await drop(new File(['x'], 'broken.parquet'));
    expect(text()).toContain('broken.parquet Failed');
    expect(errors()).toEqual([expect.stringMatching(/^\S/)]);
    expect(fixture.componentInstance.imported).toEqual([]);
  });

  it('names the files it does not take', async () => {
    await drop(new File(['x'], 'a.zip'), new File(['x'.repeat(101)], 'b.csv'));
    expect(errors()).toEqual([
      'a.zip: this kind of file cannot be read.',
      'b.csv: this file is too large.',
    ]);
  });

  it('dismisses a finished file', async () => {
    await drop(new File(['id\n1\n'], 'a.csv'));
    fixture.nativeElement.querySelector('[aria-label="Dismiss a.csv"]').click();
    await fixture.whenStable();
    expect(text()).not.toContain('1 row');
  });

  it('takes an importer with options of its own', async () => {
    const importer = TestBed.runInInjectionContext(() =>
      fileImports({ onConflict: 'replace' }),
    );
    const upload = TestBed.createComponent(FileUpload);
    upload.componentRef.setInput('importer', importer);
    await upload.whenStable();
    await importer.add([new File(['id\n1\n'], 'a.csv')]);
    const [again] = await importer.add([new File(['id\n1\n2\n'], 'a.csv')]);
    await upload.whenStable();
    expect(again).toMatchObject({ table: 'a', rowCount: 2 });
    expect(
      upload.nativeElement.querySelectorAll('[data-slot=item]'),
    ).toHaveLength(2);
  });

  it('says how many rows were left out, and why for the first ones', async () => {
    const importer = TestBed.runInInjectionContext(() =>
      fileImports({ csv: { ignore_errors: true, header: true } }),
    );
    const upload = TestBed.createComponent(FileUpload);
    upload.componentRef.setInput('importer', importer);
    const wrong = Array.from({ length: 5 }, () => '9,9,9\n').join('');
    await importer.add([new File([`id,n\n1,1\n2,2\n${wrong}`], 'a.csv')]);
    await upload.whenStable();
    const part = upload.nativeElement.querySelector('[data-slot=rejected]');
    // Where a screen reader hears of it.
    expect(part.closest('[aria-live=polite]')).not.toBeNull();
    const said = part.textContent.replace(/\s+/g, ' ');
    expect(said).toContain('5 rows were left out:');
    expect(said).toContain('Line 4: Expected Number of Columns: 2 Found: 3');
    expect(said).toContain('and 2 more');
    expect(part.querySelectorAll('li')).toHaveLength(4);
  });

  it('finishes quietly when it is gone before the file is in', async () => {
    const failed = vi.fn();
    process.on('unhandledRejection', failed);
    const event = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: {
        types: ['Files'],
        files: [new File(['id\n1\n'], 'late.csv')],
      },
    });
    fixture.nativeElement
      .querySelector('[data-slot=dropzone]')
      .dispatchEvent(event);
    fixture.destroy();
    const duckdb = TestBed.inject(DuckDB);
    await vi.waitUntil(() =>
      duckdb.query(sql`FROM late`).then(
        () => true,
        () => false,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off('unhandledRejection', failed);
    expect(failed).not.toHaveBeenCalled();
    expect(fixture.componentInstance.imported).toEqual([]);
  });

  it('takes classes that win over its own', () => {
    const root = fixture.nativeElement.querySelector('dk-file-upload');
    expect(root.classList).toContain('gap-8');
    expect(root.classList).not.toContain('gap-2');
  });
});

const POLISH: FileUploadLabels = {
  add: 'Dodaj pliki',
  drop: 'Upuść',
  hint: (types) => `Typy: ${types}`,
  waiting: 'Czeka',
  loading: 'Trwa',
  failed: 'Błąd',
  rows: (count, text) => `wiersze: ${text} (${count})`,
  dismiss: (file) => `Usuń ${file}`,
  rejectedRows: (count, text) => `pominięte: ${text} (${count})`,
  rejectedRow: (line) => `linia ${line}`,
  moreRejectedRows: (count, text) => `jeszcze ${text} (${count})`,
  wrongType: (file) => `${file} zły typ`,
  tooLarge: (file) => `${file} za duży`,
  tooMany: (file) => `${file} za dużo`,
};

/** Made at the first look at the labels, and with an effect, as many language services have. */
@Injectable({ providedIn: 'root' })
class Language {
  readonly current = signal('pl');
  readonly seen: string[] = [];
  constructor() {
    effect(() => this.seen.push(this.current()));
  }
}

describe('FileUpload with a list', () => {
  const entry = (id: number, more: Partial<FileImport>): FileImport => ({
    id,
    file: new File([], `f${id}.csv`),
    status: 'done',
    table: `t${id}`,
    rowCount: 1234567,
    ...more,
  });
  const LIST = [
    entry(1, {
      rejectedRows: {
        count: 1234567,
        first: [{ line: 4, reason: 'Wrong', text: 'x' }],
      } as FileImport['rejectedRows'],
    }),
    entry(2, { status: 'error', error: new Error('DuckDB says no') }),
    entry(3, { status: 'waiting' }),
    entry(4, { status: 'loading' }),
    entry(5, { rowCount: 1 }),
  ];

  /** The component with a list as `fileImports()` gives it, in every state at once. */
  async function show(...providers: unknown[]) {
    TestBed.configureTestingModule({
      providers: [provideDuckDBStub(), ...providers],
    });
    const imports = signal<readonly FileImport[]>(LIST);
    const fixture = TestBed.createComponent(FileUpload);
    fixture.componentRef.setInput('importer', {
      imports,
      accept: '.csv,.json',
      add: async () => [],
      dismiss: (id: number) =>
        imports.update((all) => all.filter((it) => it.id !== id)),
    });
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    return {
      fixture,
      root,
      text: () => root.textContent.replace(/\s+/g, ' '),
      button: (name: string) =>
        root.querySelector(`[aria-label="${name}"]`) as HTMLElement,
    };
  }
  afterEach(() => document.body.replaceChildren());

  const drop = (root: HTMLElement, ...files: File[]) =>
    root.querySelector('[data-slot=dropzone]')?.dispatchEvent(
      Object.assign(new Event('drop', { cancelable: true }), {
        dataTransfer: { types: ['Files'], files },
      }),
    );

  it('speaks English without labels, with the numbers of LOCALE_ID', async () => {
    const { text } = await show({ provide: LOCALE_ID, useValue: 'de_DE' });
    expect(text()).toContain(
      'Add files .csv, .json. Files stay in your browser.',
    );
    expect(text()).toContain('t1 1.234.567 rows');
    expect(text()).toContain('1.234.567 rows were left out: Line 4: Wrong');
    expect(text()).toContain('and 1.234.564 more');
    expect(text()).toContain('t5 1 row ');
  });

  it('has a label for every word but the errors of DuckDB', async () => {
    const { fixture, root, text, button } = await show(
      provideFileUploadLabels(POLISH),
    );
    fixture.componentRef.setInput('maxSize', 1);
    await fixture.whenStable();
    drop(root, new File(['x'], 'a.zip'), new File(['xx'], 'b.csv'));
    await fixture.whenStable();
    expect(text().replace(/×/g, '').replace(/\s+/g, ' ').trim()).toBe(
      [
        'Dodaj pliki Typy: .csv, .json',
        't1 wiersze: 1,234,567 (1234567)',
        'pominięte: 1,234,567 (1234567) linia 4 jeszcze 1,234,564 (1234564)',
        't2 Błąd DuckDB says no',
        't3 Czeka t4 Trwa t5 wiersze: 1 (1)',
        // Two items of the list, with no text between them.
        'a.zip zły typb.csv za duży',
      ].join(' '),
    );
    expect(button('Usuń f1.csv')).not.toBeNull();

    root.querySelector('[data-slot=dropzone]')?.dispatchEvent(
      Object.assign(new Event('dragover', { cancelable: true }), {
        dataTransfer: { types: ['Files'] },
      }),
    );
    await fixture.whenStable();
    expect(text()).toContain('Upuść');
  });

  it('follows the language of the app, and leaves what is missing English', async () => {
    const { fixture, text } = await show(
      provideFileUploadLabels(() =>
        inject(Language).current() === 'pl' ? { add: 'Dodaj' } : {},
      ),
    );
    expect(text()).toContain('Dodaj');
    expect(text()).toContain('Waiting…');
    TestBed.inject(Language).current.set('en');
    await fixture.whenStable();
    expect(text()).toContain('Add files');
    expect(TestBed.inject(Language).seen).toEqual(['pl', 'en']);
  });

  it('keeps the place of the keyboard when a file goes off the list', async () => {
    const { fixture, root, button } = await show();
    const dismiss = async (name: string) => {
      button(name).focus();
      button(name).click();
      await fixture.whenStable();
    };
    await dismiss('Dismiss f1.csv');
    expect(document.activeElement).toBe(button('Dismiss f2.csv'));
    await dismiss('Dismiss f5.csv');
    expect(document.activeElement).toBe(button('Dismiss f2.csv'));
    await dismiss('Dismiss f2.csv');
    expect(document.activeElement).toBe(
      root.querySelector('[data-slot=button]'),
    );
  });

  it('has no accessibility problems axe can find', async () => {
    const { fixture, root } = await show();
    drop(root, new File(['x'], 'a.zip'));
    await fixture.whenStable();
    expect(root.textContent).toContain('a.zip');
    const { violations } = await axe.run(root, NO_COLORS);
    expect(violations.map(({ id }) => id)).toEqual([]);
  });

  it('takes classes for its parts, which win over its own', async () => {
    const { fixture, root } = await show();
    fixture.componentRef.setInput('classes', { item: 'px-8' });
    await fixture.whenStable();
    const item = root.querySelector('[data-slot=item]');
    expect(item?.classList).toContain('px-8');
    expect(item?.classList).not.toContain('px-2');
  });

  it('disables the button and ignores drops when disabled', async () => {
    const { fixture, root } = await show();
    const imported = vi.fn();
    fixture.componentInstance.imported.subscribe(imported);
    fixture.componentRef.setInput('disabled', true);
    await fixture.whenStable();
    const button = root.querySelector(
      '[data-slot=button]',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    drop(root, new File(['id\n1\n'], 'a.csv'));
    await fixture.whenStable();
    expect(imported).not.toHaveBeenCalled();
  });

  it('replaces the default hint with projected content', async () => {
    @Component({
      imports: [FileUpload],
      template: `<dk-file-upload>Drop sales files here</dk-file-upload>`,
    })
    class ProjectedHost {}
    TestBed.configureTestingModule({ providers: [provideDuckDBStub()] });
    const fixture = TestBed.createComponent(ProjectedHost);
    await fixture.whenStable();
    const hint = fixture.nativeElement.querySelector('[data-slot=hint]');
    expect(hint.textContent.trim()).toBe('Drop sales files here');
  });

  it('does not require provideDuckDB() when [importer] is supplied', async () => {
    const imports = signal<readonly FileImport[]>([
      {
        id: 1,
        file: new File(['id\n1\n'], 'sales.csv'),
        status: 'done',
        table: 'sales',
        rowCount: 1,
      },
    ]);
    const mockImporter = {
      imports: imports.asReadonly(),
      accept: '.csv',
      add: vi.fn(async (files: readonly File[]) =>
        files.map((file, i) => ({
          id: i + 2,
          file,
          status: 'done' as const,
          table: 'added',
          rowCount: 1,
        })),
      ),
      dismiss: vi.fn(),
    };
    TestBed.configureTestingModule({ imports: [FileUpload] });
    const fixture = TestBed.createComponent(FileUpload);
    fixture.componentRef.setInput('importer', mockImporter);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-slot=hint]')?.textContent).toContain(
      '.csv',
    );
    drop(root, new File(['id\n2\n'], 'more.csv'));
    await fixture.whenStable();
    expect(mockImporter.add).toHaveBeenCalledOnce();
    (
      root.querySelector(
        'button[aria-label="Dismiss sales.csv"]',
      ) as HTMLElement
    ).click();
    expect(mockImporter.dismiss).toHaveBeenCalledWith(1);
  });
});
