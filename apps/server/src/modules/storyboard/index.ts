import { writeUser } from '../../auth.js';
import { exportChoice, exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import sharp from 'sharp';
import { retainedAttachmentIds, ydocToScript } from '@inkwell/shared/kernel';
import { key, shotScopeIds, shotSources } from '@inkwell/shared/modules/shot-list';
import {
  collectStoryboard, makeRecoveryGroups, projectStoryboard, publicStoryboard, remapImportedFrameIds,
  removeStoryboardScope, restoreStoryboard, storyboardPdf,
  type PublicStoryboard, type StoryboardGroup, type StoryboardLayout, type StoryboardPdfImage,
} from '@inkwell/shared/modules/storyboard';
import { readProjectMediaBytes, registerMediaRetainer } from '../production-media/index.js';
import type { Env, ServerModule, ServerServices, ShareKind } from '../../core/modules/api.js';
import { guard } from './guard.js';

const share: ShareKind = {
  id: 'storyboard',
  label: 'Storyboard',
  needsDoc: true,
  validateResource: ({ doc }, resourceId) => !!doc && resourceId === null,
  resolve: ({ doc, readDocument, readProject }) => {
    const document = readDocument();
    if (!doc || !document) throw new HTTPException(404);
    const script = ydocToScript(document);
    const projection = projectStoryboard(readProject(), doc.id, shotSources(script));
    return publicStoryboard(projection, script.meta.titlePage?.title || doc.name);
  },
  allowsMedia: (data, assetId) => (data as PublicStoryboard).groups
    .some(group => group.frames.some(frame => frame.assetId === assetId)),
};

function exports({ db, projectAccess, readDoc }: ServerServices) {
  const routes = new Hono<Env>();
  const fontDir = () => process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');

  routes.get('/docs/:id/storyboard/pdf', async c => {
    const id = c.req.param('id');
    const row = db.prepare("SELECT project_id, name FROM documents WHERE id = ? AND deleted = 0 AND kind = 'script'").get(id) as
      { project_id: string; name: string } | undefined;
    if (!row) throw new HTTPException(404, { message: 'Script unavailable.' });
    projectAccess(row.project_id, c.get('user'), c.get('session'));

    validateExportOptions(c.req, ['layout', 'paper', 'recovery', 'placeholders']);
    const layout = Number(exportChoice(c.req, 'layout', ['2', '4', '6'], '4')) as StoryboardLayout;
    const paper = exportChoice(c.req, 'paper', ['a4', 'letter'], 'a4') === 'letter' ? 'Letter' : 'A4';
    const includeRecovery = exportFlag(c.req, 'recovery');
    const allowPlaceholders = !c.req.queries('placeholders') || exportFlag(c.req, 'placeholders');

    const scriptDoc = readDoc('doc:' + id);
    const projectDoc = readDoc('project:' + row.project_id);
    let script;
    let projection;
    try {
      script = ydocToScript(scriptDoc);
      projection = projectStoryboard(projectDoc, id, shotSources(script));
    } finally {
      scriptDoc.destroy();
      projectDoc.destroy();
    }

    if (projection.warnings) {
      throw new HTTPException(422, { message: 'Repair invalid storyboard data before exporting.' });
    }

    let groups: StoryboardGroup[] = projection.groups;
    if (includeRecovery && projection.recovery.length > 0) {
      const shotById = new Map(projection.shots.map(shot => [shot.id, shot]));
      groups = [...groups, ...makeRecoveryGroups(projection.recovery, shotById)];
    }

    // Snapshot & decode all referenced images before rendering.
    const images = new Map<string, StoryboardPdfImage | null>();
    const missing: string[] = [];
    for (const group of groups) {
      for (const frame of group.frames) {
        if (!frame.assetId || images.has(frame.assetId)) continue;
        const webp = readProjectMediaBytes(db, row.project_id, frame.assetId, 'full');
        if (!webp) {
          missing.push(frame.assetId.slice(0, 8));
          images.set(frame.assetId, null);
          continue;
        }
        try {
          const png = await sharp(webp).png().toBuffer();
          images.set(frame.assetId, { bytes: new Uint8Array(png), mime: 'image/png' });
        } catch {
          missing.push(frame.assetId.slice(0, 8));
          images.set(frame.assetId, null);
        }
      }
    }
    if (missing.length > 0 && !allowPlaceholders) {
      throw new HTTPException(422, {
        message: `Could not load ${missing.length === 1 ? 'image' : 'images'} (${missing.join(', ')}). Retry or export with placeholders.`,
      });
    }

    const title = projection.title || script.meta.titlePage?.title || row.name;
    const font = (file: string) => new Uint8Array(readFileSync(join(fontDir(), file)));
    const bytes = await storyboardPdf(groups, title, font, {
      layout,
      paper,
      images,
      filters: includeRecovery ? 'Including recovery frames' : undefined,
    });
    projectAccess(row.project_id, writeUser(c), c.get('session'));
    return new Response(new Uint8Array(bytes), {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="storyboard.pdf"',
      },
    });
  });

  return routes;
}

export const module: ServerModule = {
  id: 'storyboard',
  requires: ['shot-list', 'share', 'production-media'],
  register(api) {
    api.modules.add({ id: 'storyboard', label: 'Storyboard' });
    api.validators.add({ id: 'storyboard.guard', kind: 'project', beforeUpdate: guard(api.services) });
    api.shares.add(share);
    registerMediaRetainer({
      id: 'storyboard.frames-and-shots',
      *collect({ project }) {
        yield* retainedAttachmentIds(project, 'frameFields');
        yield* retainedAttachmentIds(project, 'shotImageFields');
      },
    });
    api.duplicates.add({
      id: 'storyboard.duplicate',
      allocate() {},
      copy(ctx) {
        for (const [oldId, docId] of ctx.docIds) {
          const script = ctx.scripts?.get(oldId);
          if (!script) continue;
          let snapshot;
          try { snapshot = collectStoryboard({ project: ctx.source, docId: oldId, script }, false); }
          catch (error) {
            if (error instanceof HTTPException) throw error;
            throw new HTTPException(422, { message: (error as Error).message || 'Repair invalid storyboard data before duplicating.' });
          }
          if (snapshot) {
            const remapped = new Map<string, string>();
            for (const shotId of shotScopeIds(ctx.source, oldId)) {
              remapped.set(key(['shotFields', shotId]), ctx.ids.require('shot-list.shot:' + oldId, shotId));
            }
            const outIds = new Map<string, string>();
            try {
              restoreStoryboard({ project: ctx.target, docId, script, remapped }, snapshot, 'merge', {
                asset: ctx.projects ? id => ctx.ids.allocate('production-media.asset', id, id) : undefined,
                outIds,
              });
            } catch (error) {
              if (error instanceof HTTPException) throw error;
              throw new HTTPException(422, { message: (error as Error).message || 'Could not duplicate storyboard data.' });
            }
            remapImportedFrameIds(ctx.source, ctx.target, oldId, docId, outIds);
          }
          removeStoryboardScope(ctx.target, oldId);
        }
      },
    });
    api.routes.add({
      id: 'storyboard.exports',
      order: 1,
      groups: [{ base: '/api', access: 'authenticated', routes: () => exports(api.services) }],
    });
  },
};
