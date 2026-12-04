import { rmSync } from 'node:fs';
export default function () {
  rmSync(process.env.E2E_DATA || 'test-results/e2e-data', { recursive: true, force: true });
}
