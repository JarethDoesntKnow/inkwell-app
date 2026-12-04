import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, parseKey, productionText, shotSources } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameDeleted } from '@inkwell/shared/modules/storyboard';

const directory = mkdtempSync(join(tmpdir(), 'inkwell-qa-sb3a-'));
let app: typeof import('../src/index.js').app;
let db: typeof import('../src/db.js').db;
let readDoc: typeof import('../src/collab.js').readDoc;
let withDoc: typeof import('../src/collab.js').withDoc;
let cookie: string;

function post(path: string, data: unknown, authenticated = true) {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authenticated ? { Cookie: cookie } : {}) },
    body: JSON.stringify(data),
  });
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', directory);
  vi.stubEnv('DB_FILE', join(directory, 'qa.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  ({ db } = await import('../src/db.js'));
  ({ readDoc, withDoc } = await import('../src/collab.js'));
  const response = await post('/api/setup', {
    name: 'Transfer QA', email: 'qa-sb3a@example.test', password: 'Password123!',
  }, false);
  expect(response.status).toBe(200);
  cookie = response.headers.get('set-cookie')!.split(';')[0];
});

afterAll(() => {
  db?.close();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

type ScriptLocation = { pid: string; id: string };
type Project = { id: string; documents: { id: string; kind: string }[] };
const fountain = 'INT. WORKSHOP - DAY\n\nA wrench falls.\n\nA radio crackles.';
const formats = [
  ['json', 'coverage.json'],
  ['fdx', 'coverage.fdx'],
  ['production-package', 'coverage.inkwell-production.zip'],
] as const;

function scriptIn(project: Project): ScriptLocation {
  return { pid: project.id, id: project.documents.find(doc => doc.kind === 'script')!.id };
}

async function json(response: Response) {
  const body = await response.text();
  expect(response.ok, body).toBe(true);
  return JSON.parse(body);
}

async function createScript(name: string) {
  const { project } = await json(await post('/api/projects', { name }));
  const script = scriptIn(project);
  await withDoc('doc:' + script.id, null, doc => replaceScriptInYdoc(doc, parseFountain(fountain)));
  return script;
}

async function seed({ pid, id }: ScriptLocation) {
  const doc = readDoc('doc:' + id);
  const source = shotSources(ydocToScript(doc));
  doc.destroy();
  await withDoc('project:' + pid, null, project => {
    const shot = anchorShot(project, id, source, [source.scenes[0].lineIds[1]], () => false, { title: 'Workshop angle' });
    createFrame(project, id, shot, { caption: 'Wrench', alt: 'Wrench falling beside a bench' });
    const deleted = createFrame(project, id, shot, { caption: 'Removed panel' });
    setFrameDeleted(project, id, deleted, true);
    productionText(project, 'shotNotes', id, crypto.randomUUID())!.insert(0, 'Peer shot notes');
    const orphan = crypto.randomUUID();
    productionText(project, 'frameCaption', id, orphan)!.insert(0, 'Peer frame caption');
    productionText(project, 'frameAlt', id, orphan)!.insert(0, 'Peer frame description');
    productionText(project, 'frameAlt', id, crypto.randomUUID())!.insert(0, 'Description without caption');
  });
}

function projection({ pid, id }: ScriptLocation) {
  const project = readDoc('project:' + pid);
  const doc = readDoc('doc:' + id);
  try {
    return projectStoryboard(project, id, shotSources(ydocToScript(doc)));
  } finally {
    project.destroy();
    doc.destroy();
  }
}

function semantics(location: ScriptLocation) {
  const board = projection(location);
  const frame = ({ caption, alt, deleted, incomplete, ownerStatus }: typeof board.frames[number]) =>
    ({ caption, alt, deleted, incomplete, ownerStatus });
  return {
    shots: board.activeShots.map(shot => shot.title),
    active: board.active.map(frame),
    recovery: board.recovery.map(frame).sort((a, b) => a.alt.localeCompare(b.alt)),
    recoveryNotes: board.recoveryShots.map(shot => shot.notes),
  };
}

async function download(path: string, name: string) {
  const response = await app.request(path, { headers: { Cookie: cookie } });
  expect(response.ok, response.ok ? undefined : await response.text()).toBe(true);
  return new File([await response.arrayBuffer()], name);
}

function transfer(path: string, file: File) {
  const form = new FormData();
  form.set('file', file);
  return app.request(path, { method: 'POST', headers: { Cookie: cookie }, body: form });
}

for (const [format, filename] of formats) {
  test(`${format} preserves both modules' Recovery, clears explicitly empty snapshots and keeps original import provenance`, async () => {
    const original = await createScript(format);
    const empty = await download(`/api/docs/${original.id}/export/${format}`, filename);
    const emptyBoard = semantics(original);
    await seed(original);
    const baseline = semantics(original);
    expect(baseline.recoveryNotes).toEqual(['Peer shot notes']);
    expect(baseline.recovery).toHaveLength(3);
    const file = await download(`/api/docs/${original.id}/export/${format}`, filename);
    const { document } = await json(await transfer(`/api/projects/${original.pid}/import`, file));
    const target = { pid: original.pid, id: document.id };
    expect(semantics(target)).toEqual(baseline);
    const before = projection(target);
    const localExport = await download(`/api/docs/${target.id}/export/${format}`, filename);
    await json(await transfer(`/api/docs/${target.id}/import?mode=restore`, localExport));
    expect(semantics(target)).toEqual(baseline);
    await json(await transfer(`/api/docs/${target.id}/import?mode=merge`, file));
    expect(semantics(target)).toEqual(baseline);
    expect(projection(target).frames.map(item => item.id).sort()).toEqual(before.frames.map(item => item.id).sort());
    expect(projection(target).shots.map(item => item.id).sort()).toEqual(before.shots.map(item => item.id).sort());
    await json(await transfer(`/api/docs/${original.id}/import?mode=restore`, empty));
    expect(semantics(original)).toEqual(emptyBoard);
    expect(semantics(target)).toEqual(baseline);
  });
}

test('server backup and project duplication keep shot notes and both forms of text-only frame Recovery', async () => {
  const original = await createScript('Archive Recovery');
  const older = await download(`/api/docs/${original.id}/export/json`, 'empty.json');
  await seed(original);
  const baseline = semantics(original);
  const { project } = await json(await post(`/api/projects/${original.pid}/duplicate`, { name: 'Recovery copy' }));
  expect(semantics(scriptIn(project))).toEqual(baseline);
  const { file } = await json(await post('/api/admin/backups', {}));
  const zip = await download('/api/admin/backups/' + encodeURIComponent(file), file);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  let archivedFdx: File | undefined;
  for (const extension of ['json', 'fdx']) {
    const name = Object.keys(entries).find(path => path.endsWith(`-${original.id}.${extension}`));
    expect(name).toBeDefined();
    const exported = strFromU8(entries[name!]);
    if (extension === 'fdx') archivedFdx = new File([exported], 'server-backup.fdx');
    for (const text of ['Peer shot notes', 'Peer frame caption', 'Peer frame description', 'Description without caption']) {
      expect(exported).toContain(text);
    }
  }
  await json(await transfer(`/api/docs/${original.id}/import?mode=restore`, older));
  expect(projection(original).frames).toHaveLength(0);
  await json(await transfer(`/api/docs/${original.id}/import?mode=restore`, archivedFdx!));
  expect(semantics(original)).toEqual(baseline);
});

test('merging an earlier self-export keeps a frame that became text-only Recovery', async () => {
  const original = await createScript('Recovery after undo');
  await seed(original);
  const id = projection(original).active[0].id;
  const earlier = await download(`/api/docs/${original.id}/export/json`, 'earlier.json');

  // Mirror creator Undo removing the structural registers while another editor's text remains.
  await withDoc('project:' + original.pid, null, project => {
    const fields = project.getMap('frameFields');
    for (const entry of fields.keys()) {
      const parts = parseKey(entry, 4);
      if (parts?.[0] === original.id && parts[1] === id) fields.delete(entry);
    }
    const caption = productionText(project, 'frameCaption', original.id, id)!;
    caption.delete(0, caption.length);
    caption.insert(0, 'Peer edit after the first export');
  });
  const before = semantics(original);
  expect(before.active).toEqual([]);
  expect(before.recovery).toContainEqual(expect.objectContaining({
    caption: 'Peer edit after the first export', incomplete: true,
  }));
  const self = await download(`/api/docs/${original.id}/export/json`, 'self.json');
  await json(await transfer(`/api/docs/${original.id}/import?mode=restore`, self));
  expect(semantics(original)).toEqual(before);
  await json(await transfer(`/api/docs/${original.id}/import?mode=merge`, earlier));
  expect(semantics(original)).toEqual(before);
});
