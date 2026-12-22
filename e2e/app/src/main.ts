import { bootstrapApplication } from '@angular/platform-browser';
import { Components, componentsConfig } from './components';
import { Core, coreConfig } from './core';

// Two pages: `/` for ngx-duckkit itself, `/?components` for the component packages.
const started = location.search.includes('components')
  ? bootstrapApplication(Components, componentsConfig)
  : bootstrapApplication(Core, coreConfig);

started.catch((error: unknown) => console.error(error));
