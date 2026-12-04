import { afterEach, expect, test } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBoundaries } from '../../../scripts/check-import-boundaries.mjs';
import { generateManifests } from '../../../scripts/generate-module-manifests.mjs';
import * as Y from 'yjs';
import { bootModules, collectPortable, extractPortable, restorePortable } from '../src/extensions/index.js';
import { createSharedRegistries } from '../src/extensions/sharedModules.js';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { createServerModules } from '../../../apps/server/src/core/modules/registry.js';
import { createWebModules } from '../../../apps/web/src/core/modules/registry.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const workspaces = [
  ['packages/shared', 'shared'],
  ['apps/server', 'server'],
  ['apps/web', 'web'],
] as const;
const copies: string[] = [];

function workspaceCopy(full = false) {
  const dir = mkdtempSync(path.join(tmpdir(), 'inkwell-boundaries-'));
  copies.push(dir);
  for (const [workspace] of workspaces) {
    mkdirSync(path.join(dir, workspace, 'src'), { recursive: true });
    cpSync(path.join(repo, workspace, 'package.json'), path.join(dir, workspace, 'package.json'));
    if (full) {
      cpSync(path.join(repo, workspace, 'tsconfig.json'), path.join(dir, workspace, 'tsconfig.json'));
      cpSync(path.join(repo, workspace, 'src'), path.join(dir, workspace, 'src'), { recursive: true });
    }
  }
  return dir;
}

function write(dir: string, file: string, source: string) {
  const destination = path.join(dir, file);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, source);
}

function snapshot(dir: string) {
  return new Map(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(dir, file), readFileSync(file, 'utf8')];
    }));
}

afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('production imports respect module boundaries', () => {
  expect(() => generateManifests(repo, true)).not.toThrow();
  expect(checkBoundaries(repo)).toEqual([]);
});

test('the checker rejects aliased kernel imports, deep dynamic imports and public entry cycles', () => {
  const dir = workspaceCopy();
  const shared = 'packages/shared/src';
  write(dir, 'packages/shared/tsconfig.json', '{ /* aliases */ "compilerOptions": { "paths": { "@portable/*": ["./src/*"] } } }');
  write(dir, shared + '/kernel/index.ts', `
    export type Layout = import('@inkwell/shared/modules/pagination').Layout;
    export type { Layout as LocalLayout } from '@portable/modules/pagination/index.js';
    export type PrivateLayout = import('@portable/modules/pagination/layout.mjs').Layout;
  `);
  write(dir, shared + '/modules/pagination/index.ts', "export { measure } from '@inkwell/shared/modules/formatting'; export type Layout = string;");
  write(dir, shared + '/modules/formatting/index.ts', "export { measure } from './measure.js'; export { page } from './page.js';");
  write(dir, shared + '/modules/formatting/measure.ts', "export function measure() { return import('../pagination/private/index.js'); }");
  write(dir, shared + '/modules/pagination/private/index.ts', 'export const secret = 1;');
  write(dir, shared + '/modules/pagination/layout.mts', 'export type Layout = string;');
  write(dir, shared + '/modules/formatting/page.ts', "export { measure as page } from '@inkwell/shared/modules/pagination';");

  write(dir, 'apps/server/src/modules/fixture/index.ts', "const sql = 'UPDATE projects SET name = ?';");

  const errors = checkBoundaries(dir);
  expect(errors).toEqual(expect.arrayContaining([
    expect.stringContaining("Kernel-to-module dependency (@inkwell/shared/modules/pagination)"),
    expect.stringContaining("Kernel-to-module dependency (@portable/modules/pagination/index.js)"),
    expect.stringContaining("Deep cross-module import (../pagination/private/index.js)"),
    expect.stringContaining("Kernel-to-module dependency (@portable/modules/pagination/layout.mjs)"),
    expect.stringContaining("Undeclared module dependency formatting -> pagination"),
    expect.stringContaining("Runtime file cycle:"),
    expect.stringContaining("Runtime module cycle:"),
    expect.stringContaining("Project row writes belong in the kernel repository"),
  ]));
});

test('type-only re-exports are included in a separate cycle diagnostic', () => {
  const dir = workspaceCopy();
  write(dir, 'apps/web/src/modules/writing/index.ts', "export type { Format } from '@inkwell/shared/modules/formatting';");
  write(dir, 'packages/shared/src/modules/formatting/index.ts', "export type Format = import('../../../../../apps/web/src/modules/writing/index.js').Format;");
  const errors = checkBoundaries(dir);
  expect(errors.some(error => error.startsWith('Runtime'))).toBe(false);
  expect(errors).toEqual(expect.arrayContaining([
    expect.stringContaining('Invalid workspace direction'),
    expect.stringContaining('Type-involving file cycle:'),
    expect.stringContaining('Type-involving module cycle:'),
  ]));
});

test('Shot List is discovered by changing only its module directories and generated manifests', () => {
  const dir = workspaceCopy(true);
  const before = snapshot(dir);
  for (const [workspace, fixture] of workspaces) {
    const source = path.join(repo, 'scripts/fixtures/shot-list', fixture, 'index.ts');
    write(dir, workspace + '/src/modules/sample-shot-list/index.ts',
      readFileSync(source, 'utf8').replaceAll("'shot-list", "'sample-shot-list"));
  }
  expect(() => generateManifests(dir, true)).toThrow('out of date');
  generateManifests(dir);
  generateManifests(dir, true);

  expect(checkBoundaries(dir)).toEqual([]);
  const after = snapshot(dir);
  expect([...before.keys()].filter(file => !after.has(file))).toEqual([]);
  expect([...after.keys()].filter(file => after.get(file) !== before.get(file)).sort()).toEqual(workspaces.flatMap(([workspace]) => [
    workspace + '/src/bootstrap/modules.generated.ts',
    workspace + '/src/modules/sample-shot-list/index.ts',
  ]).sort());
  for (const [workspace] of workspaces) {
    expect(after.get(workspace + '/src/bootstrap/modules.generated.ts')).toContain("from '../modules/sample-shot-list/index.js'");
  }
});


// The fixtures are written for src/modules/shot-list inside each workspace, so
// tsc cannot follow them from here; load them by computed path at runtime only.
async function loadFixture(workspace: 'shared' | 'server' | 'web') {
  const file = path.join(repo, 'scripts/fixtures/shot-list', workspace, 'index.ts');
  return (await import(/* @vite-ignore */ file)).module;
}

test('Shot List contributes a view, command, share renderer and portable data through the registries', async () => {
  const [shotListShared, shotListServer, shotListWeb] = await Promise.all(
    (['shared', 'server', 'web'] as const).map(loadFixture));
  const shared = bootModules([shotListShared], createSharedRegistries,
    api => api, api => api.portable.seal());
  const server = createServerModules([shotListServer], {} as Parameters<typeof createServerModules>[1]);
  const web = createWebModules([shotListWeb]);

  await expect(web.views.get('shot-list.view')?.load()).resolves.toHaveProperty('default', expect.any(Function));
  const command = await web.commands.get('shot-list.count')?.load();
  expect(command?.run()).toBe(1);

  const share = server.shares.get('shot-list')!;
  const data = await share.resolve({
    projectId: 'project',
    doc: null,
    readProject: () => { throw new Error('Unexpected project read'); },
    readDocument: () => null,
  }, null);
  const renderer = web.shareRenderers.get('shot-list')!;
  expect(renderer.parseData(data)).toEqual(['Wide shot']);
  expect(() => renderer.parseData([1])).toThrow('Invalid shot list');
  await expect(renderer.load()).resolves.toHaveProperty('default', expect.any(Function));

  const project = new Y.Doc();
  const restored = new Y.Doc();
  try {
    const context = { project, docId: 'doc', script: parseFountain('INT. ROOM - DAY') };
    project.getMap('shot-list').set('doc', ['Wide shot']);
    const portable = collectPortable(shared.portable, context);
    const values = extractPortable(shared.portable, portable);
    expect(values['shot-list.entries']).toEqual({ version: 1, value: ['Wide shot'] });
    restorePortable(shared.portable, { ...context, project: restored }, values);
    expect(restored.getMap('shot-list').get('doc')).toEqual(['Wide shot']);
  } finally {
    project.destroy();
    restored.destroy();
  }
});
