import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { collectProductionGarbage, productionId, productionLimits } from '@inkwell/shared/kernel';
import {
  collectContacts, contactsCsv, contactsPdf, contactsRestoreScope, duplicateContacts, parseProjectContactsArchive,
  projectContacts, restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';
import { writeUser } from '../../auth.js';
import { advanceDocumentGeneration, notifyDocumentReplacement, saveState } from '../../collab.js';
import { readObject } from '../../body.js';
import type { Env, ServerModule, ServerServices } from '../../core/modules/api.js';
import { exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { contactsGuard, isContactText } from './guard.js';

function exportIds(request: HonoRequest, field: string) {
  const values = request.queries(field);
  if (!values) return undefined;
  try {
    if (values.length !== 1 || values[0].length > 24_000) throw new Error();
    const ids: unknown = JSON.parse(values[0]);
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(productionId)) throw new Error();
    const unique = new Set(ids);
    if (unique.size !== ids.length) throw new Error();
    return unique;
  } catch { throw new HTTPException(400, { message: 'Choose up to 100 distinct IDs for ' + field + '.' }); }
}

function routes(services: ServerServices) {
  const app = new Hono<Env>();
  app.get('/projects/:id/contacts/:format', async c => {
    const { id, format } = c.req.param();
    services.projectAccess(id, c.get('user'), c.get('session'));
    if (!['csv', 'pdf', 'archive'].includes(format)) throw new HTTPException(404);
    validateExportOptions(c.req, format === 'archive' ? [] : ['phone', 'email', 'archived', 'department', 'departments', 'people']);
    const department = c.req.queries('department');
    if (department && (department.length !== 1 || !productionId(department[0]))) throw new HTTPException(400, { message: 'Choose one department.' });
    const selected = exportIds(c.req, 'people');
    const departments = exportIds(c.req, 'departments');
    if (department && departments) throw new HTTPException(400, { message: 'Choose one department filter.' });
    const options = { selected, departments,
      phone: exportFlag(c.req, 'phone'), email: exportFlag(c.req, 'email'), archived: exportFlag(c.req, 'archived'), department: department?.[0],
    };
    const project = services.readDoc('project:' + id);
    c.header('Cache-Control', 'private, no-store');
    try {
      if (format === 'archive') {
        let contacts;
        try { contacts = collectContacts(project); }
        catch (error) { throw new HTTPException(422, { message: (error as Error).message }); }
        c.header('Content-Disposition', 'attachment; filename="contacts.json"');
        return c.json({ projectId: id, contacts });
      }
      const directory = projectContacts(project);
      if (directory.blocked) throw new HTTPException(422, { message: 'Repair oversized Contacts data before exporting.' });
      c.header('Content-Disposition', 'attachment; filename="contacts.' + format + '"');
      if (format === 'csv') {
        c.header('Content-Type', 'text/csv; charset=utf-8');
        return c.body(contactsCsv(directory, options));
      }
      const fonts = process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
      const bytes = await contactsPdf(directory, file => readFileSync(join(fonts, file)), options);
      services.projectAccess(id, writeUser(c), c.get('session'));
      c.header('Content-Type', 'application/pdf');
      return c.body(new Uint8Array(bytes));
    } finally { project.destroy(); }
  });
  app.post('/projects/:id/contacts/archive', async c => {
    const id = c.req.param('id');
    const check = () => services.projectAccess(id, writeUser(c), c.get('session'), 'owner');
    check();
    validateExportOptions(c.req, []);
    const raw = await readObject({ req: { json: async () => {
      const reader = c.req.raw.body?.getReader();
      if (!reader) return null;
      const decoder = new TextDecoder();
      let size = 0, body = '';
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > 64 * 1024 * 1024) {
            await reader.cancel();
            return { tooLarge: true };
          }
          body += decoder.decode(next.value, { stream: true });
        }
      } finally { reader.releaseLock(); }
      return JSON.parse(body + decoder.decode());
    } } }, true);
    check();
    if (raw.tooLarge === true) throw new HTTPException(413, { message: 'Contacts archive is too large.' });
    let block;
    try {
      block = parseProjectContactsArchive(raw, id).contacts;
    } catch { throw new HTTPException(422, { message: 'Choose a valid Contacts archive from this project.' }); }
    const name = 'project:' + id;
    await services.withDoc(name, writeUser(c), live => {
      check();
      const staged = new Y.Doc({ gcFilter: collectProductionGarbage });
      try {
        Y.applyUpdate(staged, Y.encodeStateAsUpdate(live));
        restoreContactsArchive(staged, block);
        const update = Y.encodeStateAsUpdate(staged, Y.encodeStateVector(live));
        const generation = services.db.transaction(() => {
          saveState(name, staged);
          return advanceDocumentGeneration(name, contactsRestoreScope);
        }).immediate();
        Y.applyUpdate(live, update);
        notifyDocumentReplacement(name, generation);
      } finally { staged.destroy(); }
    });
    return c.json({ ok: true });
  });
  return app;
}

export const module: ServerModule = {
  id: 'contacts',
  register(api) {
    const { services } = api;
    api.modules.add({ id: 'contacts', label: 'Contacts' });
    api.routes.add({ id: 'contacts.routes', groups: [{ base: '/api', access: 'authenticated', routes: () => routes(services) }] });
    api.validators.add({ id: 'contacts.guard', kind: 'project', beforeUpdate: contactsGuard(),
      isTextRoot: isContactText, maxTextLength: productionLimits.hardStoredNote });
    for (const kind of ['script', 'notes', 'mindmap', 'comments', 'chat'] as const) {
      api.validators.add({ id: 'contacts.scope.' + kind, kind, beforeUpdate: contactsGuard(false) });
    }
    api.backups.add({
      id: 'contacts.archive', version: 1, fields: () => ({}),
      *collect({ project, projectId, docId }) {
        if (!docId && projectId) yield { path: 'contacts.json',
          data: new TextEncoder().encode(JSON.stringify({ projectId, contacts: collectContacts(project) })) };
      },
    });
    api.duplicates.add({
      id: 'contacts.duplicate', order: 5, allocate() {},
      copy(ctx) {
        try {
          const characters = projectContacts(ctx.source).characters;
          duplicateContacts(ctx.source, ctx.target, (id, replacement) => ctx.ids.allocate('contacts', id, replacement),
            id => characters.has(id) ? id : ctx.remapOrphanDocument(id));
        } catch (error) { throw new HTTPException(422, { message: (error as Error).message }); }
      },
    });
  },
};
