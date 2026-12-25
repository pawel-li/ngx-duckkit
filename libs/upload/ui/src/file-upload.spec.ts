import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { FileImport, fileImports } from 'ngx-duckkit-upload';
import { FileUpload } from './file-upload';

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
    expect(
      fixture.nativeElement
        .querySelector('[data-slot=error]')
        .textContent.trim(),
    ).not.toBe('');
    expect(fixture.componentInstance.imported).toEqual([]);
  });

  it('names the files it does not take', async () => {
    await drop(new File(['x'], 'a.zip'), new File(['x'.repeat(101)], 'b.csv'));
    expect(text()).toContain('a.zip: this kind of file cannot be read.');
    expect(text()).toContain('b.csv: this file is too large.');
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
