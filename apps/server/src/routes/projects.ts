import { lockingRoutes } from '#modules/locking';
import { createSearchRoutes } from '#modules/search';
import { defaultServerModules } from '../bootstrap/modules.js';
import { membershipRoutes, unlockRoutes, updateProjectAccess } from '#modules/access';
import { createDocument, deleteDocument, deleteProject, docAccess, insertCopiedDocument, insertProject, listProjects, projectDocuments, projectRow, projectView, updateDocument, updateProjectDetails, writeDocAccess } from '../kernel/document/repository.js';
import { transferRoutes } from '#modules/transfer';
import { pdfBatchRoutes } from '#modules/pdf';
import { templateDoc } from '@inkwell/shared/modules/formatting';
import { duplicateData } from '../core/modules/data.js';
import { prepareScript } from '@inkwell/shared/kernel';
import { Hono } from 'hono';
import * as Y from 'yjs';
import { type Block } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { projectAccess, requireUser, writeUser, type Env } from '../auth.js';
import { db, id } from '../db.js';
import { readDoc, saveState } from '../collab.js';
import { translationRoutes } from '#modules/translation';

import { publicIntegrations } from '../bootstrap/integrations.js';
import { speechRoutes } from '#modules/read-aloud';
import { historyRoutes } from '#modules/history';
import { revisionRoutes } from '#modules/revisions';
import { projectBody } from '../core/http/projectBody.js';

export const projectRoutes = new Hono<Env>();
projectRoutes.use('*', requireUser);

const KINDS = ['script', 'notes', 'mindmap', 'folder'] as const;

// ---------------------------------------------------------------------------
// Projects

projectRoutes.get('/projects', (c) => {
  const u = c.get('user');
  const rows = listProjects(u.id);
  return c.json({ projects: rows.map((p) => projectView(p, u)) });
});

projectRoutes.post('/projects', async (c) => {
  const b = await projectBody(c);
  const u = writeUser(c);
  const pid = id('p');
  const name = String(b.name || 'Untitled Project').slice(0, 120);
  insertProject(pid, name, u, String(b.folder || ''));
  if (b.kind !== 'empty') createDocument(pid, 'script', b.docName || name, null, u, templateDoc(String(b.template || 'feature'), name));
  return c.json({ project: projectView(projectRow(pid), u) });
});

projectRoutes.get('/projects/:id', (c) => {
  const a = projectAccess(c.req.param('id'), c.get('user'), c.get('session'));
  return c.json({ project: projectView(a.project, c.get('user')) });
});

projectRoutes.patch('/projects/:id', async (c) => {
  const pid = c.req.param('id');
  const b = await projectBody(c);
  const user = writeUser(c);
  const a = projectAccess(pid, user, c.get('session'), 'editor');
  db.transaction(() => {
    updateProjectDetails(pid, b);
    updateProjectAccess(pid, a.role, b);
  }).immediate();
  return c.json({ project: projectView(projectRow(pid), user) });
});

projectRoutes.delete('/projects/:id', (c) => {
  const pid = c.req.param('id');
  projectAccess(pid, writeUser(c), c.get('session'), 'owner');
  deleteProject(pid);
  return c.json({ ok: true });
});

projectRoutes.route('/', unlockRoutes);

projectRoutes.post('/projects/:id/duplicate', c => {
  const u = writeUser(c);
  const src = projectAccess(c.req.param('id'), u, c.get('session'), 'viewer').project;
  const pid = id('p');
  const docs = projectDocuments(src.id);
  const idMap = new Map(docs.map(doc => [doc.id, id('d')]));
  const cleanups: (() => void)[] = [];
  try {
    db.transaction(() => {
      insertProject(pid, `${src.name} (copy)`, u, src.folder);
      const scripts = new Map<string, ReturnType<typeof ydocToScript>>();
      for (const row of docs) {
        const newId = idMap.get(row.id)!;
        insertCopiedDocument(newId, pid, row.parent_id ? idMap.get(row.parent_id) ?? null : null, row);
        if (row.kind === 'folder') continue;
        const source = readDoc('doc:' + row.id);
        try {
          if (row.kind === 'script') scripts.set(row.id, ydocToScript(source));
          saveState('doc:' + newId, source);
        } finally { source.destroy(); }
      }
      const project = readDoc('project:' + src.id);
      try {
        duplicateData(project, idMap, undefined, {
          projects: { source: src.id, target: pid }, scripts, rollback: cleanup => cleanups.push(cleanup),
        });
        saveState('project:' + pid, project);
      } finally { project.destroy(); }
    }).immediate();
  } catch (error) {
    for (const cleanup of cleanups.reverse()) cleanup();
    throw error;
  }
  return c.json({ project: projectView(projectRow(pid), u) });
});

// ---------------------------------------------------------------------------
// Members and invites

projectRoutes.route('/', membershipRoutes);

// ---------------------------------------------------------------------------
// Documents

projectRoutes.post('/projects/:id/docs', async (c) => {
  const pid = c.req.param('id');
  const b = await projectBody(c);
  const user = writeUser(c);
  projectAccess(pid, user, c.get('session'), 'editor');
  const kind = KINDS.includes(b.kind as typeof KINDS[number]) ? b.kind as typeof KINDS[number] : 'script';
  const name = String(b.name || (kind === 'notes' ? 'Untitled note' : kind === 'folder' ? 'New folder' : kind === 'mindmap' ? 'Mind map' : 'Untitled script')).slice(0, 120);
  const d = createDocument(pid, kind, name, b.parentId || null, user, kind === 'script' ? templateDoc(String(b.template || 'feature'), name) : b.content);
  return c.json({ document: d });
});

projectRoutes.patch('/docs/:id', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  return c.json({ document: updateDocument(doc, b) });
});

projectRoutes.delete('/docs/:id', (c) => {
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  return c.json({ ok: true, deleted: deleteDocument(doc.id) });
});

projectRoutes.get('/docs/:id/script', (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  return c.json({ document: doc, script: prepareScript({ project: readDoc(`project:${doc.project_id}`), docId: doc.id, script: ydocToScript(readDoc(`doc:${doc.id}`)) }) });
});

projectRoutes.route('/', lockingRoutes);
projectRoutes.route('/', transferRoutes);
projectRoutes.route('/', pdfBatchRoutes);

// ---------------------------------------------------------------------------
// History, snapshots and comparisons

projectRoutes.route('/', historyRoutes);

// ---------------------------------------------------------------------------
// Revisions (revision-admin only)

projectRoutes.route('/', revisionRoutes);

// ---------------------------------------------------------------------------
// AutoTranslate: translate the script into a new document, keeping structure

projectRoutes.route('/', translationRoutes);

// ---------------------------------------------------------------------------
// Search across a project

projectRoutes.route('/', createSearchRoutes(() => defaultServerModules().documentText));

// ---------------------------------------------------------------------------
// Integrations

projectRoutes.get('/integrations', (c) => c.json(publicIntegrations()));

projectRoutes.route('/', speechRoutes);

export type { Block };
