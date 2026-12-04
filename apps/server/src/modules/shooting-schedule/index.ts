import { writeUser } from '../../auth.js';
import { hasProjectResource } from '../../kernel/sync/projectResources.js';
import { productionLimits } from '@inkwell/shared/kernel';
import { exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ydocToScript, productionId } from '@inkwell/shared/kernel';
import {
  collectSchedule, duplicateSchedule, field, projectSchedule, publicSchedule, readScheduleRegisters, scheduleCsv, schedulePdf,
  type ScheduleSource,
} from '@inkwell/shared/modules/shooting-schedule';
import type { Env, ServerModule, ServerServices, ShareKind } from '../../core/modules/api.js';
import { safeFile } from '../../kernel/document/downloadName.js';
import { isScheduleTextRoot, scheduleGuard } from './guard.js';

function projection(services: ServerServices, projectId: string, scheduleId: string | null, project = services.readDoc('project:' + projectId)) {
  try {
    const refs = readScheduleRegisters(project).maps;
    const ids = new Set<string>();
    const links = refs.get('scScheduleScripts')!;
    for (const id of links.keys()) {
      if (field(links, id, 'scheduleId') !== scheduleId) continue;
      const docId = field<string>(links, id, 'docId');
      if (docId) ids.add(docId);
    }
    const row = services.db.prepare("SELECT name FROM documents WHERE id = ? AND project_id = ? AND kind = 'script' AND deleted = 0");
    const sources = new Map<string, ScheduleSource>();
    for (const id of ids) {
      const script = row.get(id, projectId) as { name: string } | undefined;
      if (!script) { sources.set(id, { name: 'Unavailable script', gone: true }); continue; }
      const doc = services.readDoc('doc:' + id);
      try { sources.set(id, { name: script.name, script: ydocToScript(doc) }); }
      finally { doc.destroy(); }
    }
    return projectSchedule(project, sources);
  } finally { project.destroy(); }
}

const publicBoards = 'schedule.public-boards';

function shares(services: ServerServices): ShareKind {
  return {
    id: 'schedule', label: 'Shooting Schedule', needsDoc: false,
    validateResource(ctx, id) {
      return productionId(id) && hasProjectResource(services.db, ctx.projectId, publicBoards, id);
    },
    resolve(ctx, id) {
      const board = projection(services, ctx.projectId, id, ctx.readProject()).boards.find(item => item.id === id);
      if (!board) throw new HTTPException(404);
      return publicSchedule(board);
    },
  };
}

function routes(services: ServerServices) {
  const app = new Hono<Env>();
  app.get('/projects/:id/schedule/:scheduleId/:format', async c => {
    const { id, scheduleId, format } = c.req.param();
    services.projectAccess(id, c.get('user'), c.get('session'));
    if (!productionId(scheduleId) || !['pdf', 'csv', 'summary.csv', 'preview'].includes(format)) throw new HTTPException(404);
    validateExportOptions(c.req, ['notes', 'inactive']);
    const notes = exportFlag(c.req, 'notes');
    const inactive = exportFlag(c.req, 'inactive');
    const result = projection(services, id, scheduleId);
    if (result.blocked) throw new HTTPException(422, { message: 'Repair oversized schedule data before exporting.' });
    const board = result.boards.find(item => item.id === scheduleId);
    if (!board) throw new HTTPException(404);
    c.header('Cache-Control', 'private, no-store');
    if (format === 'preview') return c.json(publicSchedule(board));
    const extension = format === 'pdf' ? 'pdf' : 'csv';
    const name = safeFile(board.name).slice(0, 100).replace(/[^\x20-\x7E]/g, '_');
    c.header('Content-Disposition', `attachment; filename="${name}.${extension}"`);
    if (format !== 'pdf') {
      c.header('Content-Type', 'text/csv; charset=utf-8');
      return c.body(scheduleCsv(board, format === 'summary.csv', notes));
    }
    const fonts = process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
    const bytes = await schedulePdf(board, file => readFileSync(join(fonts, file)), { inactive, notes });
    services.projectAccess(id, writeUser(c), c.get('session'));
    c.header('Content-Type', 'application/pdf');
    return c.body(new Uint8Array(bytes));
  });
  return app;
}

export const module: ServerModule = {
  id: 'schedule', requires: ['breakdown', 'share'],
  register(api) {
    const { services } = api;
    api.modules.add({ id: 'schedule', label: 'Shooting Schedule' });
    api.validators.add({ id: 'schedule.guard', kind: 'project', beforeUpdate: scheduleGuard(services), isTextRoot: isScheduleTextRoot, maxTextLength: productionLimits.hardStoredNote });
    api.projectResources.add({ id: publicBoards, *collect(doc) {
      const registers = readScheduleRegisters(doc);
      if (registers.blocked) return;
      const boards = registers.maps.get('scSchedules')!;
      for (const id of boards.keys()) {
        if (field(boards, id, 'exists') === true && field(boards, id, 'name') !== undefined &&
          field(boards, id, 'placement')) yield id;
      }
    } });
    api.shares.add(shares(services));
    api.routes.add({ id: 'schedule.exports', order: 1, groups: [{ base: '/api', access: 'authenticated', routes: () => routes(services) }] });
    api.duplicates.add({
      id: 'schedule.duplicate',
      allocate() {},
      copy(ctx) {
        try { duplicateSchedule(ctx.source, ctx.target, ctx.docIds, (oldId, newId) => ctx.ids.allocate('schedule', oldId, newId), ctx.remapOrphanDocument); }
        catch (error) { throw new HTTPException(422, { message: (error as Error).message }); }
      },
    });
    api.backups.add({
      id: 'schedule.archive', version: 1,
      fields: () => ({}),
      *collect({ project, docId }) {
        if (!docId) yield { path: 'shooting-schedule.json', data: new TextEncoder().encode(JSON.stringify(collectSchedule(project))) };
      },
    });
  },
};
