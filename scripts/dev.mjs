import { generateManifests } from './generate-module-manifests.mjs';

generateManifests();
// Runs the API server (with auto-reload) and the Vite dev server together.
import { spawn } from 'node:child_process';
const procs = [];
const run = (name, cmd, args, env = {}) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env }, shell: process.platform === 'win32' });
  const tag = (s) => s.toString().split('\n').filter(Boolean).map((l) => `[${name}] ${l}`).join('\n') + '\n';
  p.stdout.on('data', (d) => process.stdout.write(tag(d)));
  p.stderr.on('data', (d) => process.stderr.write(tag(d)));
  p.on('exit', (code) => { console.log(`[${name}] exited ${code}`); procs.forEach((q) => q !== p && q.kill()); process.exit(code ?? 0); });
  procs.push(p);
};
const port = process.env.PORT || '8787';
run('server', 'npx', ['tsx', 'watch', '--clear-screen=false', 'apps/server/src/index.ts'], { PORT: port });
run('web', 'npx', ['vite', '--config', 'apps/web/vite.config.ts', 'apps/web'], { INKWELL_API: `http://localhost:${port}` });
process.on('SIGINT', () => procs.forEach((p) => p.kill('SIGINT')));
