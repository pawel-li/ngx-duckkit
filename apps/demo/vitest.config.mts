import { defineConfig } from 'vitest/config';

// The first test of a file starts DuckDB, which takes seconds on a busy CI machine.
export default defineConfig({ test: { testTimeout: 30_000 } });
