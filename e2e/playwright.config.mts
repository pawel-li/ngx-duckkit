import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../dist/e2e-results',
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  // Each page starts a DuckDB of its own, which takes a processor to itself for a moment.
  workers: process.env['CI'] ? 2 : 4,
  // Enough for DuckDB to start on a slow machine.
  expect: { timeout: 15_000 },
  fullyParallel: true,
  webServer: [
    // The packed libraries in an app of their own.
    {
      command: 'python3 -m http.server 4400 --bind 127.0.0.1 -d ../dist/e2e',
      url: 'http://127.0.0.1:4400',
    },
    // The workbench demo, as the docs show it.
    {
      command:
        'python3 -m http.server 4401 --bind 127.0.0.1 -d ../docs/public/workbench',
      url: 'http://127.0.0.1:4401',
    },
    // The docs, as they are published.
    {
      command: 'npx vitepress preview ../docs --port 4402',
      url: 'http://localhost:4402/ngx-duckkit/',
    },
  ],
  use: { baseURL: 'http://127.0.0.1:4400' },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
});
