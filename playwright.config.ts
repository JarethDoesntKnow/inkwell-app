import { installSharedModules } from '@inkwell/shared/modules';
import { defineConfig } from '@playwright/test';

installSharedModules();

const PORT = Number(process.env.E2E_PORT || 8795);
const DATA = process.env.E2E_DATA || 'test-results/e2e-data';
process.env.E2E_DATA = DATA;
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: process.env.E2E_OUT || 'test-results/artifacts',
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1400, height: 900 }, trace: 'retain-on-failure' },
  // builder: cleanup must run before the web server opens SQLite, not in globalSetup after it starts.
  webServer: {
    command: `node e2e/start-server.mjs`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), DATA_DIR: DATA, BACKUP_ENABLED: '0', ...(process.env.WEB_DIST ? { WEB_DIST: process.env.WEB_DIST } : {}) },
    timeout: 30_000,
  },
});
