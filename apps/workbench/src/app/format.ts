import type { SqlColumnType } from 'ngx-duckkit';

const DAY = 86_400_000;

/** A value as text, with dates and times as DuckDB writes them, in UTC. */
export function formatValue(value: unknown, type: SqlColumnType): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    switch (type) {
      case 'date':
        return day(value);
      case 'timestamp':
        return `${day(value)} ${time(value)}`;
      case 'timestamptz':
        return `${day(value)} ${time(value)}+00`;
      case 'time':
        // The end of the day, which DuckDB has as a time of its own.
        return value === DAY ? '24:00:00' : time(value);
    }
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** `2026-01-31`, `12026-01-31` or `0044-03-15 (BC)`. */
function day(ms: number): string {
  const date = new Date(split(ms).ms);
  const year = date.getUTCFullYear();
  // The year before 1 is 1 BC, which JavaScript calls 0.
  const digits = String(year > 0 ? year : 1 - year).padStart(4, '0');
  const rest = date.toISOString().slice(-'-01-31T00:00:00.000Z'.length, -14);
  return `${digits}${rest}${year > 0 ? '' : ' (BC)'}`;
}

/** `03:04:05`, with the milliseconds and microseconds when there are any. */
function time(ms: number): string {
  const { ms: whole, micros } = split(ms);
  const text = new Date(whole).toISOString().slice(-13, -1);
  return `${text}${String(micros).padStart(3, '0')}`.replace(/\.?0+$/, '');
}

/** Rounded down, as a `Date` rounds towards 1970, with the microseconds that are left. */
function split(ms: number): { ms: number; micros: number } {
  const all = Math.round(ms * 1000);
  // So far away, a number no longer holds the microseconds.
  if (!Number.isSafeInteger(all)) return { ms: Math.floor(ms), micros: 0 };
  const micros = ((all % 1000) + 1000) % 1000;
  return { ms: (all - micros) / 1000, micros };
}
