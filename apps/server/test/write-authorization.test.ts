import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { join } from 'node:path';
import { homedir } from 'node:os';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { createSession } = await import('../src/auth.js');
const { db, hashPassword, setIntegrations } = await import('../src/db.js');

const owner = 'authorization-owner';
const actor = 'authorization-actor';
const project = 'authorization-project';
const doc = 'authorization-doc';
const group = 'authorization-group';
let session: string;

beforeAll(() => {
  const insert = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,?,1)');
  insert.run(owner, 'owner@example.test', 'Owner', 'unused', 1);
  insert.run(actor, 'actor@example.test', 'Actor', hashPassword('example-password'), 1);
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(project, 'Production', owner);
  db.prepare("INSERT INTO documents(id,project_id,kind,name,sort,created_at,updated_at) VALUES (?,?,'script','Script',1,1,1)").run(doc, project);
  db.prepare("INSERT INTO groups(id,name,kind,created_by,created_at) VALUES (?,?,'team',?,1)").run(group, 'Team', owner);
});

beforeEach(() => {
  db.prepare('UPDATE users SET disabled = 0, is_admin = 1 WHERE id = ?').run(actor);
  db.prepare("UPDATE projects SET owner_id = ?, name = 'Production' WHERE id = ?").run(actor, project);
  db.prepare("UPDATE documents SET name = 'Script' WHERE id = ?").run(doc);
  db.prepare('DELETE FROM documents WHERE project_id = ? AND id != ?').run(project, doc);
  db.prepare('DELETE FROM share_links WHERE project_id = ?').run(project);
  db.prepare("INSERT OR REPLACE INTO project_members(project_id,user_id,role,revision_admin,added_at) VALUES (?,?,'editor',1,1)").run(project, actor);
  setIntegrations({ registration: 'open', backup: { dir: join(homedir(), '.cache', 'inkwell-qa', 'tmp', 'm5r3-backup-fixture') } });
  session = createSession(actor);
});

const registered = [...new Set(app.routes
  .filter(({ method }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
  .map(({ method, path }) => method + ' ' + path))];
const bodyless = new Set([
  'POST /api/admin/backups', 'POST /api/auth/logout', 'POST /api/invites/:token/accept', 'POST /api/projects/:id/duplicate',
]);
const publicStatus = new Map([
  ['/api/setup', 409],
  ['/api/auth/login', 403],
  ['/api/auth/signup', 403],
  ['/api/auth/logout', 200],
]);
const rawJson = new Set(['/api/projects/:id/moodboards/archive', '/api/projects/:id/moodboards/:boardId/releases', '/api/projects/:id/contacts/archive', '/api/projects/:id/callsheets/archive', '/api/projects/:id/callsheets/weather',
  '/api/projects/:id/callsheets/:sheetId/publish', '/api/projects/:id/callsheets/releases/:releaseId/grants']);
const media = '/api/projects/:projectId/production-media';
const json = { email: 'actor@example.test', password: 'example-password', name: 'New name', label: 'Test', lineId: 'line', recipients: ['Crew'] };

test.each(registered)('%s resolves its authorization at the mutation boundary', async route => {
  const [method, pattern] = route.split(' ');
  const scope = pattern.split('/')[2];
  const targetId = scope === 'docs' ? doc : scope === 'groups' ? group : scope === 'admin' ? owner : project;
  const path = pattern.replace(/:(\w+)/g, (_, key) => key === 'id' ? targetId : key === 'projectId' ? project : 'fixture');
  const multipart = pattern.endsWith('/import') || pattern === media;
  const readsBody = method !== 'DELETE' && !bodyless.has(route);
  const headers = { cookie: 'inkwell_session=' + session };
  const form = new FormData();
  form.append('file', new File(['INT. STAGE - DAY\n\nAction.'], 'test.fountain'));
  if (pattern === media) form.append('docId', doc);
  const request = new Request('http://localhost' + path, {
    method, headers, body: readsBody ? multipart ? form : JSON.stringify(json) : undefined,
  });
  let reads = 0;
  const projectScoped = (scope === 'projects' && pattern !== '/api/projects') || scope === 'docs';
  const adminScoped = scope === 'admin';
  const groupScoped = scope === 'groups' && pattern !== '/api/groups';
  const refreshRoles = () => {
    db.prepare('UPDATE users SET is_admin = 0 WHERE id = ?').run(actor);
    if (projectScoped) {
      db.prepare('UPDATE projects SET owner_id = ? WHERE id = ?').run(owner, project);
      db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(project, actor);
    }
    if (!projectScoped && !adminScoped && !groupScoped) {
      db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(actor);
      if (pattern === '/api/auth/signup') setIntegrations({ registration: 'closed' });
    }
  };
  if (!readsBody) refreshRoles();
  else if (rawJson.has(pattern) || pattern === media) {
    const body = request.body;
    Object.defineProperty(request, 'body', { get() { reads++; refreshRoles(); return body; } });
  } else {
    const reader = multipart ? 'formData' : 'text';
    const read = request[reader].bind(request);
    Object.defineProperty(request, reader, { async value() {
      const value = await read();
      reads++;
      refreshRoles();
      return value;
    } });
  }
  const response = await app.request(request);
  expect(reads).toBe(readsBody ? 1 : 0);
  expect(response.status, await response.text()).toBe(publicStatus.get(pattern) ??
    (projectScoped || adminScoped || groupScoped ? 403 : 401));
});

function heldJsonRequest(method: string, path: string, payload: unknown) {
  let bodyReading!: () => void;
  const reading = new Promise<void>((resolve) => { bodyReading = resolve; });
  let releaseBody!: () => void;
  const released = new Promise<void>((resolve) => { releaseBody = resolve; });
  const request = new Request('http://localhost' + path, {
    method,
    headers: { cookie: 'inkwell_session=' + session, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const readText = request.text.bind(request);
  Object.defineProperty(request, 'text', {
    async value() {
      bodyReading();
      await released;
      return readText();
    },
  });
  return { request, reading, releaseBody };
}

test('demoting an editor to viewer while the request body is held returns 403 with no write', async () => {
  // Actor starts as a non-admin editor on owner's project.
  db.prepare('UPDATE users SET is_admin = 0 WHERE id = ?').run(actor);
  db.prepare('UPDATE projects SET owner_id = ? WHERE id = ?').run(owner, project);
  db.prepare("INSERT OR REPLACE INTO project_members(project_id,user_id,role,revision_admin,added_at) VALUES (?,?,'editor',0,1)").run(project, actor);

  // 1. PATCH /api/projects/:id
  {
    const { request, reading, releaseBody } = heldJsonRequest('PATCH', `/api/projects/${project}`, { name: 'Hijacked' });
    const pending = app.request(request);
    await reading;
    db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(project, actor);
    releaseBody();
    const res = await pending;
    expect(res.status, await res.text()).toBe(403);
    expect((db.prepare('SELECT name FROM projects WHERE id = ?').get(project) as { name: string }).name).toBe('Production');
  }

  // Restore editor for next route check
  db.prepare("UPDATE project_members SET role = 'editor' WHERE project_id = ? AND user_id = ?").run(project, actor);

  // 2. POST /api/projects/:id/docs
  {
    const { request, reading, releaseBody } = heldJsonRequest('POST', `/api/projects/${project}/docs`, { kind: 'notes', name: 'Sneaky note' });
    const pending = app.request(request);
    await reading;
    db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(project, actor);
    releaseBody();
    const res = await pending;
    expect(res.status, await res.text()).toBe(403);
    expect(db.prepare('SELECT id FROM documents WHERE project_id = ?').all(project)).toEqual([{ id: doc }]);
  }

  // Restore editor for next route check
  db.prepare("UPDATE project_members SET role = 'editor' WHERE project_id = ? AND user_id = ?").run(project, actor);

  // 3. PATCH /api/docs/:id
  {
    const { request, reading, releaseBody } = heldJsonRequest('PATCH', `/api/docs/${doc}`, { name: 'Renamed by viewer' });
    const pending = app.request(request);
    await reading;
    db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(project, actor);
    releaseBody();
    const res = await pending;
    expect(res.status, await res.text()).toBe(403);
    expect((db.prepare('SELECT name FROM documents WHERE id = ?').get(doc) as { name: string }).name).toBe('Script');
  }

  // Restore editor for next route check
  db.prepare("UPDATE project_members SET role = 'editor' WHERE project_id = ? AND user_id = ?").run(project, actor);

  // 4. POST /api/projects/:id/share-links
  {
    const { request, reading, releaseBody } = heldJsonRequest('POST', `/api/projects/${project}/share-links`, { kind: 'breakdown', docId: doc, label: 'Leaked' });
    const pending = app.request(request);
    await reading;
    db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(project, actor);
    releaseBody();
    const res = await pending;
    expect(res.status, await res.text()).toBe(403);
    expect(db.prepare('SELECT token FROM share_links WHERE project_id = ?').all(project)).toEqual([]);
  }
});
