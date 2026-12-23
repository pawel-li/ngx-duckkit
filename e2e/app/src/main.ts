import { bootstrapApplication } from '@angular/platform-browser';
import { Components, componentsConfig } from './components';
import { Core, coreConfig } from './core';
import { Persistent, persistentConfig } from './persistent';
import { Refresh, refreshConfig } from './refresh';
import { Tables, tablesConfig } from './tables';

// Five pages: `/` for ngx-duckkit itself, `/?tables` for the tables that provideDuckDB() loads,
// `/?refresh` for loading them again, `/?components` for the component packages, and
// `/?persistent` for all of it, with NgRx and TanStack, on a database in OPFS.
const page = new URLSearchParams(location.search);
const started = page.has('persistent')
  ? bootstrapApplication(Persistent, persistentConfig)
  : page.has('components')
    ? bootstrapApplication(Components, componentsConfig)
    : page.has('tables')
      ? bootstrapApplication(Tables, tablesConfig)
      : page.has('refresh')
        ? bootstrapApplication(Refresh, refreshConfig)
        : bootstrapApplication(Core, coreConfig);

started.catch((error: unknown) => console.error(error));
