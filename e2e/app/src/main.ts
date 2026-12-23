import { bootstrapApplication } from '@angular/platform-browser';
import { Components, componentsConfig } from './components';
import { Core, coreConfig } from './core';
import { Tables, tablesConfig } from './tables';

// Three pages: `/` for ngx-duckkit itself, `/?tables` for the tables that provideDuckDB() loads,
// and `/?components` for the component packages.
const started = location.search.includes('components')
  ? bootstrapApplication(Components, componentsConfig)
  : location.search.includes('tables')
    ? bootstrapApplication(Tables, tablesConfig)
    : bootstrapApplication(Core, coreConfig);

started.catch((error: unknown) => console.error(error));
