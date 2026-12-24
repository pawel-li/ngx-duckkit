import { Component } from '@angular/core';
import { FILE_READERS, fileImports } from 'ngx-duckkit-upload';
import { FileUpload } from 'ngx-duckkit-upload/ui';

@Component({
  selector: 'app-upload-options',
  imports: [FileUpload],
  template: `
    <!-- #region docs -->
    <dk-file-upload [importer]="importer" [maxSize]="5_000_000">
      CSV, Parquet, JSON or a log file, up to 5 MB.
    </dk-file-upload>
    <!-- #endregion docs -->
  `,
})
export class UploadOptions {
  // #region importer
  readonly importer = fileImports({
    // A second sales.csv replaces the table of the first.
    onConflict: 'replace',
    // Also reads .log files, as CSV.
    readers: { ...FILE_READERS, '.log': 'read_csv' },
  });
  // #endregion importer
}
