import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'test/e2e',
  fullyParallel: true,
  workers: 7,
  timeout: 55_000,
  expect: { timeout: 8000 },
  reporter: 'list',
  webServer: { command: 'node test/e2e/server.mjs', port: 8787, reuseExistingServer: false },
})
