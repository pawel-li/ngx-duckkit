import { bootstrapApplication } from '@angular/platform-browser';
import { provideDuckDB } from 'ngx-duckkit';
import { Workbench } from './app/workbench';
import { seed } from './app/seed';

bootstrapApplication(Workbench, {
  providers: [provideDuckDB({ init: seed })],
}).catch((error: unknown) => console.error(error));
