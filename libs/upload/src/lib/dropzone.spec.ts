import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RejectedFile } from './check-files';
import { DkDropzone } from './dropzone';

@Component({
  imports: [DkDropzone],
  template: `<div
    dkDropzone
    #zone="dkDropzone"
    [accept]="accept()"
    [multiple]="multiple()"
    [maxSize]="10"
    [disabled]="disabled()"
    (dropped)="dropped.push($event)"
    (rejected)="rejected.push($event)"
  >
    <button (click)="zone.open()">Pick</button>
  </div>`,
})
class Host {
  readonly accept = signal('.csv,text/plain,image/*');
  readonly multiple = signal(true);
  readonly disabled = signal(false);
  readonly dropped: (readonly File[])[] = [];
  readonly rejected: (readonly RejectedFile[])[] = [];
}

describe('DkDropzone', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let zone: HTMLElement;
  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    await fixture.whenStable();
    zone = fixture.nativeElement.querySelector('[dkDropzone]');
  });

  // jsdom has no DragEvent.
  const drag = (
    type: string,
    files: File[] = [],
    { types = ['Files'], relatedTarget = null as Element | null } = {},
  ) => {
    const event = Object.assign(
      new Event(type, { bubbles: true, cancelable: true }),
      {
        dataTransfer: { types, files, dropEffect: 'none' },
        relatedTarget,
      },
    );
    zone.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const file = (name: string, type = '', size = 1) =>
    new File(['x'.repeat(size)], name, { type });
  const names = (lists: (readonly File[])[]) =>
    lists.map((l) => l.map((f) => f.name));

  it('takes dropped files, and keeps the browser from opening them', () => {
    expect(drag('dragover').defaultPrevented).toBe(true);
    expect(drag('drop', [file('a.csv'), file('b.CSV')]).defaultPrevented).toBe(
      true,
    );
    expect(names(host.dropped)).toEqual([['a.csv', 'b.CSV']]);
    expect(host.rejected).toEqual([]);
  });

  it('sorts out files by extension, MIME type and size', () => {
    drag('drop', [
      file('a.csv'),
      file('b.txt', 'text/plain'),
      file('c.png', 'image/png'),
      file('d.zip', 'application/zip'),
      file('e.csv', '', 11),
    ]);
    expect(names(host.dropped)).toEqual([['a.csv', 'b.txt', 'c.png']]);
    expect(host.rejected[0].map((r) => [r.file.name, r.reason])).toEqual([
      ['d.zip', 'type'],
      ['e.csv', 'size'],
    ]);
  });

  it.each(['*/*', '*'])('takes any file for %s', async (accept) => {
    host.accept.set(accept);
    await fixture.whenStable();
    drag('drop', [file('a.csv'), file('b.png', 'image/png')]);
    expect(names(host.dropped)).toEqual([['a.csv', 'b.png']]);
  });

  it('takes one file when it is not multiple', async () => {
    host.multiple.set(false);
    await fixture.whenStable();
    drag('drop', [file('a.csv'), file('b.csv')]);
    expect(names(host.dropped)).toEqual([['a.csv']]);
    expect(host.rejected[0][0].reason).toBe('count');
  });

  it('shows data-dragging while files are over it, also over what is inside', () => {
    const shown = () => zone.hasAttribute('data-dragging');
    drag('dragenter');
    expect(shown()).toBe(true);
    drag('dragleave', [], { relatedTarget: zone.querySelector('button') });
    expect(shown()).toBe(true);
    drag('dragleave');
    expect(shown()).toBe(false);
    drag('dragenter');
    drag('drop', [file('a.csv')]);
    expect(shown()).toBe(false);
  });

  it('leaves dragged text to the browser', () => {
    expect(
      drag('dragover', [], { types: ['text/plain'] }).defaultPrevented,
    ).toBe(false);
    expect(drag('drop', [], { types: ['text/plain'] }).defaultPrevented).toBe(
      false,
    );
    expect(zone.hasAttribute('data-dragging')).toBe(false);
  });

  it('does nothing while disabled', async () => {
    host.disabled.set(true);
    await fixture.whenStable();
    const click = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockReturnValue();
    // The browser would otherwise open the file, and the page would be gone.
    expect(drag('dragover').defaultPrevented).toBe(true);
    expect(drag('drop', [file('a.csv')]).defaultPrevented).toBe(true);
    expect(zone.hasAttribute('data-dragging')).toBe(false);
    zone.querySelector('button')?.click();
    expect(host.dropped).toEqual([]);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('opens a file picker with the same rules', () => {
    const click = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockReturnValue();
    zone.querySelector('button')?.click();
    const picker = click.mock.contexts[0] as HTMLInputElement;
    click.mockRestore();
    expect(picker).toMatchObject({
      type: 'file',
      multiple: true,
      accept: host.accept(),
    });

    Object.defineProperty(picker, 'files', { value: [file('a.csv')] });
    picker.dispatchEvent(new Event('change'));
    expect(names(host.dropped)).toEqual([['a.csv']]);
  });

  it('rejects a dotfile without a base name and accepts names ending in ..csv', () => {
    drag('drop', [file('.csv'), file('foo..csv')]);
    expect(names(host.dropped)).toEqual([['foo..csv']]);
    expect(host.rejected[0].map((r) => [r.file.name, r.reason])).toEqual([
      ['.csv', 'type'],
    ]);
  });

  it('clears data-dragging when disabled mid-drag and keeps it cleared when re-enabled', async () => {
    drag('dragenter');
    expect(zone.hasAttribute('data-dragging')).toBe(true);
    host.disabled.set(true);
    await fixture.whenStable();
    expect(zone.hasAttribute('data-dragging')).toBe(false);
    host.disabled.set(false);
    await fixture.whenStable();
    expect(zone.hasAttribute('data-dragging')).toBe(false);
  });

  it('ignores files from an already-open picker if disabled before change fires', async () => {
    const click = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockReturnValue();
    zone.querySelector('button')?.click();
    const picker = click.mock.contexts[0] as HTMLInputElement;
    click.mockRestore();

    host.disabled.set(true);
    await fixture.whenStable();
    Object.defineProperty(picker, 'files', { value: [file('a.csv')] });
    picker.dispatchEvent(new Event('change'));
    expect(host.dropped).toEqual([]);
    expect(host.rejected).toEqual([]);
  });

  it('matches .csv.gz case-insensitively and trims whitespace around accept entries', async () => {
    host.accept.set(' .csv.gz , .tsv ');
    await fixture.whenStable();
    drag('drop', [
      file('a.CSV.GZ'),
      file('b.tsv'),
      file('c.gz'),
      file('d.csv'),
    ]);
    expect(names(host.dropped)).toEqual([['a.CSV.GZ', 'b.tsv']]);
    expect(host.rejected[0].map((r) => [r.file.name, r.reason])).toEqual([
      ['c.gz', 'type'],
      ['d.csv', 'type'],
    ]);
  });

  it('accepts boolean attribute shorthand for disabled and multiple', async () => {
    @Component({
      imports: [DkDropzone],
      template: `<div
        dkDropzone
        #zone="dkDropzone"
        disabled
        multiple="false"
        (dropped)="dropped.push($event)"
      ></div>`,
    })
    class BoolHost {
      readonly dropped: (readonly File[])[] = [];
    }
    const boolFixture = TestBed.createComponent(BoolHost);
    await boolFixture.whenStable();
    const el = boolFixture.nativeElement.querySelector(
      '[dkDropzone]',
    ) as HTMLElement;
    const dropEvent = Object.assign(
      new Event('drop', { bubbles: true, cancelable: true }),
      { dataTransfer: { types: ['Files'], files: [file('a.csv')] } },
    );
    el.dispatchEvent(dropEvent);
    expect(boolFixture.componentInstance.dropped).toEqual([]);
    expect(
      boolFixture.debugElement.children[0].injector.get(DkDropzone).disabled(),
    ).toBe(true);
    expect(
      boolFixture.debugElement.children[0].injector.get(DkDropzone).multiple(),
    ).toBe(false);
  });
});
