import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { sqlResource, toSqlQuery } from 'ngx-duckkit';
import { loadTime } from './load-time';

const EXAMPLES = [
  {
    label: 'Revenue by product',
    sql: `SELECT product, count(*) AS orders, sum(amount) AS revenue
FROM orders
GROUP BY ALL
ORDER BY revenue DESC`,
  },
  {
    label: 'Monthly trend',
    sql: `SELECT strftime(ordered_on, '%Y-%m') AS month, count(*) AS orders, round(sum(amount)) AS revenue
FROM orders
GROUP BY ALL
ORDER BY month`,
  },
  {
    label: 'Best seller per region',
    sql: `FROM orders
SELECT region, product, sum(quantity) AS units
GROUP BY region, product
QUALIFY row_number() OVER (PARTITION BY region ORDER BY units DESC) = 1
ORDER BY region`,
  },
  { label: 'Describe the table', sql: 'SUMMARIZE orders' },
];

const MAX_ROWS = 200;

/** Statements that return rows and work as a subquery, so a `LIMIT` can be put around them. */
const QUERY_START =
  /^(?:--[^\n]*\n\s*)*(?:select|from|with|values|summarize|describe|show|table)\b/i;

/**
 * Caps a query typed in the playground at `limit` rows, so a large result cannot freeze the
 * page: DuckDB stops early, and only the rows shown are turned into objects. Anything that is
 * not a single query, such as DDL, `PRAGMA` or several statements, runs as typed.
 */
function capped(text: string, limit: number): string {
  const query = text.trim().replace(/;$/, '');
  if (!QUERY_START.test(query) || query.includes(';')) return text;
  // The line breaks keep a trailing `--` comment from swallowing the closing parenthesis.
  return `FROM (\n${query}\n) LIMIT ${limit}`;
}

@Component({
  selector: 'app-sql-playground',
  templateUrl: './sql-playground.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SqlPlayground {
  protected readonly examples = EXAMPLES;
  protected readonly maxRows = MAX_ROWS;
  protected readonly draft = signal(EXAMPLES[0].sql);

  /** The query last run; the resource stays idle until the first run. */
  readonly #submitted = signal<string | undefined>(undefined);
  // The whole text is the user's own SQL, so it goes through toSqlQuery() rather than the tag.
  // It asks for one row more than is shown, to tell whether there were more.
  protected readonly result = sqlResource(() => {
    const text = this.#submitted();
    return text === undefined
      ? undefined
      : toSqlQuery(capped(text, MAX_ROWS + 1));
  });
  protected readonly elapsed = loadTime(() => this.result.isLoading());

  readonly #rows = computed(() =>
    this.result.hasValue() ? this.result.value() : [],
  );
  protected readonly rows = computed(() => this.#rows().slice(0, MAX_ROWS));
  protected readonly truncated = computed(() => this.#rows().length > MAX_ROWS);
  protected readonly columns = computed(() =>
    Object.keys(this.rows()[0] ?? {}),
  );

  protected run(text = this.draft()): void {
    this.draft.set(text);
    if (this.#submitted() === text) this.result.reload();
    else this.#submitted.set(text);
  }

  protected format(value: unknown): string {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'object') return JSON.stringify(value);
    if (typeof value === 'number' && !Number.isInteger(value))
      return value.toFixed(2);
    return String(value);
  }
}
