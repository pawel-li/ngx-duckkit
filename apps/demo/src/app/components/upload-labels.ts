import { Component } from '@angular/core';
import {
  FileUpload,
  FileUploadLabels,
  provideFileUploadLabels,
} from 'ngx-duckkit-upload/ui';

// #region docs
const plural = new Intl.PluralRules('pl');
const WIERSZE: Partial<Record<Intl.LDMLPluralRule, string>> = {
  one: 'wiersz',
  few: 'wiersze',
};
const wiersze = (count: number) =>
  `${count.toLocaleString('pl')} ${WIERSZE[plural.select(count)] ?? 'wierszy'}`;

const POLISH: FileUploadLabels = {
  add: 'Dodaj pliki',
  drop: 'Upuść, aby dodać',
  hint: (types) => `${types}. Pliki zostają w przeglądarce.`,
  waiting: 'Czeka…',
  loading: 'Wczytywanie…',
  failed: 'Błąd',
  rows: wiersze,
  dismiss: (file) => `Usuń z listy: ${file}`,
  rejectedRows: (count) => `Pominięto ${wiersze(count)}:`,
  rejectedRow: (line, reason) => `Linia ${line}: ${reason}`,
  moreRejectedRows: (count) => `i jeszcze ${wiersze(count)}`,
  wrongType: (file) => `${file}: nie można odczytać takiego pliku.`,
  tooLarge: (file) => `${file}: plik jest za duży.`,
  tooMany: (file) => `${file}: tylko jeden plik naraz.`,
};

@Component({
  selector: 'app-upload-labels',
  imports: [FileUpload],
  // For the whole app, put it in app.config.ts.
  providers: [provideFileUploadLabels(POLISH)],
  template: `<dk-file-upload lang="pl" />`,
})
export class UploadLabels {}
// #endregion docs
