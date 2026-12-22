import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../dist/e2e-results',
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4400' },
  webServer: {
    command: 'python3 -m http.server 4400 --bind 127.0.0.1 -d ../dist/e2e',
    url: 'http://127.0.0.1:4400',
  },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
});
