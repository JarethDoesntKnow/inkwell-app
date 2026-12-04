import { rmSync } from 'node:fs';

// Open SQLite only after clearing the previous run's data.
rmSync(process.env.DATA_DIR || 'test-results/e2e-data', { recursive: true, force: true });
const { start } = await import('../apps/server/dist/index.js');
start();
