import { bootstrapApplication } from '@angular/platform-browser';
import { Components, componentsConfig } from './components';
import { Core, coreConfig } from './core';
import { Persistent, persistentConfig } from './persistent';
import { Tables, tablesConfig } from './tables';

// Four pages: `/` for ngx-duckkit itself, `/?tables` for the tables that provideDuckDB() loads,
// `/?components` for the component packages, and
// `/?persistent` for all of it, with NgRx and TanStack, on a database in OPFS.
const page = new URLSearchParams(location.search);
const started = page.has('persistent')
  ? bootstrapApplication(Persistent, persistentConfig)
  : page.has('components')
    ? bootstrapApplication(Components, componentsConfig)
    : page.has('tables')
      ? bootstrapApplication(Tables, tablesConfig)
      : bootstrapApplication(Core, coreConfig);

started.catch((error: unknown) => console.error(error));
