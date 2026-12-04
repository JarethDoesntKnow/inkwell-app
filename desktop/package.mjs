import { spawnSync } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = dirname(fileURLToPath(import.meta.url));
const root = join(desktop, '..');
const runtime = join(desktop, '.runtime');
const nodeVersion = '24.23.0';
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run this build with npm run package.');

function run(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}`);
}

async function stage(relative) {
  const destination = join(runtime, relative);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(root, relative), destination, { recursive: true });
}

run(process.execPath, [npmCli, 'run', 'build'], root);
await rm(runtime, { recursive: true, force: true });
for (const file of [
  'package.json', 'package-lock.json', 'apps/server/package.json', 'apps/web/package.json',
  'packages/shared/package.json', 'apps/server/dist', 'apps/web/dist',
]) await stage(file);

// Install and rebuild native dependencies with the exact Node shipped in the app.
const platform = process.platform === 'win32' ? 'win' : process.platform;
const nodePackage = `node-${platform}-${process.arch}`;
const archive = join(runtime, `${nodePackage}-${nodeVersion}.tgz`);
const executable = process.platform === 'win32' ? 'node.exe' : 'node';
const nodeDir = join(runtime, 'node');
await mkdir(nodeDir);
run(process.execPath, [npmCli, 'pack', `${nodePackage}@${nodeVersion}`, '--silent'], runtime);
run('tar', ['-xf', archive, '--strip-components=1', '-C', nodeDir, `package/bin/${executable}`], runtime);
await rm(archive);
const license = await fetch(`https://raw.githubusercontent.com/nodejs/node/v${nodeVersion}/LICENSE`);
if (!license.ok) throw new Error(`The bundled Node.js license could not be downloaded (${license.status}).`);
await writeFile(join(nodeDir, 'LICENSE'), await license.text());

const nodeBin = join(nodeDir, 'bin');
const bundledNode = join(nodeBin, executable);
const env = {
  ...process.env,
  PATH: [nodeBin, process.env.PATH].filter(Boolean).join(delimiter),
  npm_config_target: nodeVersion,
};
run(bundledNode, [npmCli, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], runtime, env);
run(bundledNode, [npmCli, 'rebuild'], runtime, env);

// Replace npm workspace links with the only workspace files the built server
// resolves at runtime. This also keeps Windows junctions out of the installer.
const scope = join(runtime, 'node_modules', '@inkwell');
await rm(scope, { recursive: true, force: true });
const shared = join(scope, 'shared');
await mkdir(shared, { recursive: true });
await cp(join(root, 'packages', 'shared', 'package.json'), join(shared, 'package.json'));
await cp(join(root, 'packages', 'shared', 'fonts'), join(shared, 'fonts'), { recursive: true });
await cp(join(desktop, 'server.mjs'), join(runtime, 'server.mjs'));
