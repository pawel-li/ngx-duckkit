import { ApplicationConfig } from '@angular/core';
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      init: ({ connection }) =>
        connection.query(`
          CREATE TABLE orders AS
          SELECT
            i AS id,
            'Rubber duck ' || i AS product,
            i * 10 AS amount
          FROM range(1, 101) t(i)`),
    }),
  ],
};
