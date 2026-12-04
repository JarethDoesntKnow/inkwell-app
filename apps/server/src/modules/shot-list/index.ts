import { writeUser } from '../../auth.js';
import { productionLimits } from '@inkwell/shared/kernel';
import { exportChoice, exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { guard, validateProductionTextRoots } from './guard.js';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ydocToScript } from '@inkwell/shared/kernel';
import {
  collectShots, key, remapImportedShotIds, removeShotScope, restoreShots, isProductionText, projectShots,
  publicShots, shotScopeIds, shotSources, shotsCsv, shotsPdf,
} from '@inkwell/shared/modules/shot-list';
import type { Env, ServerModule, ServerServices, ShareKind } from '../../core/modules/api.js';

export { validateProductionTextRoots };

const share: ShareKind = {
  id: 'shot-list',
  label: 'Shot list',
  needsDoc: true,
  validateResource: ({ doc }, resourceId) => !!doc && resourceId === null,
  resolve: ({ doc, readDocument, readProject }) => {
    const document = readDocument();
    if (!doc || !document) throw new HTTPException(404);
    const script = ydocToScript(document);
    const { active } = projectShots(readProject(), doc.id, shotSources(script));
    return publicShots(active, script.meta.titlePage?.title || doc.name);
  },
  allowsMedia: (data, assetId) => (data as ReturnType<typeof publicShots>).shots
    .some(shot => shot.images.some(image => image.assetId === assetId)),
};

function exports({ db, projectAccess, readDoc }: ServerServices) {
  const routes = new Hono<Env>();
  const fontDir = () => process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
  routes.get('/docs/:id/shot-list/:format', async c => {
    const format = c.req.param('format');
    if (format !== 'csv' && format !== 'pdf') throw new HTTPException(404);
    const id = c.req.param('id');
    const row = db.prepare("SELECT project_id, name FROM documents WHERE id = ? AND deleted = 0 AND kind = 'script'").get(id) as
      { project_id: string; name: string } | undefined;
    if (!row) throw new HTTPException(404, { message: 'Script unavailable.' });
    projectAccess(row.project_id, c.get('user'), c.get('session'));
    validateExportOptions(c.req, format === 'pdf' ? ['recovery', 'paper'] : ['recovery']);
    const paper = exportChoice(c.req, 'paper', ['a4', 'letter'], 'a4');
    const includeRecovery = exportFlag(c.req, 'recovery');
    const script = ydocToScript(readDoc('doc:' + id));
    const { shots, active, warnings } = projectShots(readDoc('project:' + row.project_id), id, shotSources(script));
    if (warnings) throw new HTTPException(422, { message: 'Repair invalid shot data before exporting.' });
    const rows = includeRecovery ? shots : active;
    const title = script.meta.titlePage?.title || row.name;
    const headers = {
      'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
      'content-disposition': 'attachment; filename="shots.' + format + '"',
    };
    if (format === 'csv') return new Response(shotsCsv(rows, title), { headers });
    const font = (file: string) => new Uint8Array(readFileSync(join(fontDir(), file)));
    const bytes = await shotsPdf(rows, title, font, {
      paper: paper === 'letter' ? 'Letter' : 'A4',
      filters: includeRecovery ? 'Including recovery shots' : undefined,
    });
    projectAccess(row.project_id, writeUser(c), c.get('session'));
    return new Response(new Uint8Array(bytes), { headers });
  });
  return routes;
}

export const module: ServerModule = {
  id: 'shot-list', requires: ['share', 'production-media'],
  register(api) {
    api.modules.add({ id: 'shot-list', label: 'Shot List' });
    api.validators.add({ id: 'shot-list.text', kind: 'project', isTextRoot: isProductionText, maxTextLength: productionLimits.hardStoredNote, beforeUpdate: guard(api.services) });
    api.shares.add(share);
    api.duplicates.add({
      id: 'shot-list.duplicate',
      allocate(ctx) {
        for (const [oldId] of ctx.docIds) {
          for (const shotId of shotScopeIds(ctx.source, oldId)) {
            ctx.ids.allocate('shot-list.shot:' + oldId, shotId);
          }
        }
      },
      copy(ctx) {
        for (const [oldId, docId] of ctx.docIds) {
          const script = ctx.scripts?.get(oldId);
          if (!script) continue;
          let snapshot;
          try { snapshot = collectShots({ project: ctx.source, docId: oldId, script }, false); }
          catch (error) {
            if (error instanceof HTTPException) throw error;
            throw new HTTPException(422, { message: (error as Error).message || 'Repair invalid shot data before duplicating.' });
          }
          if (snapshot) {
            const remapped = new Map<string, string>();
            for (const shotId of shotScopeIds(ctx.source, oldId)) {
              remapped.set(key(['shotFields', shotId]), ctx.ids.require('shot-list.shot:' + oldId, shotId));
            }
            const outIds = new Map<string, string>();
            try {
              restoreShots({ project: ctx.target, docId, script, remapped }, snapshot, 'merge', {
                preserveSourceIds: true,
                asset: ctx.projects ? id => ctx.ids.allocate('production-media.asset', id, id) : undefined,
                outIds,
              });
            } catch (error) {
              if (error instanceof HTTPException) throw error;
              throw new HTTPException(422, { message: (error as Error).message || 'Could not duplicate shot data.' });
            }
            remapImportedShotIds(ctx.source, ctx.target, oldId, docId, outIds);
          }
          removeShotScope(ctx.target, oldId);
        }
      },
    });
    api.routes.add({ id: 'shot-list.exports', order: 1, groups: [{ base: '/api', access: 'authenticated', routes: () => exports(api.services) }] });
  },
};
