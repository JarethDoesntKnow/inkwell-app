import { breakdownRecord, breakdownShareFields, breakdownSceneShareFields, breakdownItemShareFields } from '@inkwell/shared/modules/breakdown';
import { jsonText } from '../../safeJson.js';
import { strToU8 } from 'fflate';
import { readAllSceneRecords, remapBreakdownDocs } from '@inkwell/shared/modules/breakdown';
import { scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
/**
 * Script breakdown: exports and the view-only shared sheets.
 *
 * The breakdown itself is computed from the script (tags and character cues)
 * plus what the project document holds for it: elements added by hand, sheet
 * notes and the element records (status, notes…).
 */
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { BREAKDOWN_CATEGORIES, computeBreakdown, manualItemsOf, notesOf, readSceneRecords, readElementRecords, writeBreakdownCsv, writeBreakdownHtml, writeElementsCsv, type Breakdown, type ElementRecord } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import { type ScriptDoc } from '@inkwell/shared/kernel';
import type { DocumentRow, Env, ServerModule, ServerServices, ShareKind } from '../../core/modules/api.js';
import type { Doc } from 'yjs';

function breakdownOf(document: Doc, project: Doc, docId: string): { script: ScriptDoc; breakdown: Breakdown; details: Record<string, ElementRecord> } {
  const script = ydocToScript(document);
  const records = readSceneRecords(project, docId);
  const breakdown = computeBreakdown(scriptWithElementNames(project, script), undefined, { manual: manualItemsOf(records), notes: notesOf(records) });
  return { script, breakdown, details: readElementRecords(project) };
}

const safeFile = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim() || 'script';

function exportRoutes({ db, projectAccess, readDoc }: ServerServices) {
  const routes = new Hono<Env>();

  /** Per-scene CSV, elements CSV, printable sheets. */
  routes.get('/docs/:id/breakdown/:kind', (c) => {
    const doc = db.prepare("SELECT * FROM documents WHERE id = ? AND deleted = 0 AND kind = 'script'").get(c.req.param('id')) as DocumentRow | undefined;
    if (!doc) throw new HTTPException(404, { message: 'Document not found' });
    projectAccess(doc.project_id, c.get('user'), c.get('session'));
    const { script, breakdown, details } = breakdownOf(readDoc(`doc:${doc.id}`), readDoc(`project:${doc.project_id}`), doc.id);
    const kind = c.req.param('kind');
    const name = encodeURIComponent(safeFile(doc.name));
    if (kind === 'scenes.csv') return new Response(writeBreakdownCsv(script, breakdown), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}-breakdown.csv"` } });
    if (kind === 'elements.csv') return new Response(writeElementsCsv(script, details, breakdown), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}-elements.csv"` } });
    if (kind === 'sheets.html') return new Response(writeBreakdownHtml(script, details, breakdown), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
    throw new HTTPException(404, { message: 'Unknown breakdown export' });
  });
  return routes;
}

/** What an outside reader of the breakdown sheets gets: the sheets, and nothing of the script's text. */
const breakdownShare: ShareKind = {
  id: 'breakdown',
  label: 'Breakdown sheets',
  needsDoc: true,
  resolve: ({ doc, readDocument, readProject }) => {
    const document = readDocument();
    if (!doc || !document) throw new HTTPException(404);
    const { script, breakdown, details } = breakdownOf(document, readProject(), doc.id);
    return breakdownShareFields.pick({
      title: script.meta.titlePage?.title || doc.name,
      categories: BREAKDOWN_CATEGORIES,
      scenes: breakdown.scenes
        .filter((s) => !s.scene.omitted && !s.scene.cut)
        .map((s) => breakdownSceneShareFields.pick({
          id: s.scene.id,
          number: s.scene.number,
          heading: s.scene.heading,
          intExt: s.scene.intExt,
          location: s.scene.location,
          time: s.scene.time,
          page: s.scene.page,
          length: s.scene.lengthLabel,
          synopsis: s.scene.synopsis,
          notes: s.notes || '',
          items: Object.fromEntries(Object.entries(s.items).map(([cat, list]) => [cat, list.map(i => {
            const record = breakdownRecord(details, i);
            return breakdownItemShareFields.pick({ name: i.name, count: i.count, status: record?.status || '', notes: record?.notes || '' });
          })])),
        })),
    });
  },
};

export const module: ServerModule = {
  id: 'breakdown', requires: ['entities', 'share'],
  register(api) {
    api.shares.add(breakdownShare);
    api.validators.add({ id: 'breakdown.notes', kind: 'project', isTextRoot: name => name.startsWith('bdnote:') });
    api.duplicates.add({ id: 'breakdown.duplicate', allocate() {}, copy: ctx => remapBreakdownDocs(ctx.target, new Map(ctx.docIds)) });
    api.backups.add({
      id: 'breakdown.backup', version: 1,
      fields: ctx => ctx.docId ? {} : { elements: readElementRecords(ctx.project), breakdown: readAllSceneRecords(ctx.project) },
      collect(ctx) {
        if (!ctx.script || !ctx.docId) return [
          { path: 'modules/breakdown/elements.json', data: strToU8(jsonText(readElementRecords(ctx.project), 2)) },
          { path: 'modules/breakdown/breakdown.json', data: strToU8(jsonText(readAllSceneRecords(ctx.project), 2)) },
        ];
        const s = ctx.script;
        const records = readSceneRecords(ctx.project, ctx.docId);
        const bd = computeBreakdown(scriptWithElementNames(ctx.project, s), undefined, { manual: manualItemsOf(records), notes: notesOf(records) });
        return [
          { path: 'breakdown.csv', data: strToU8(writeBreakdownCsv(s, bd)) },
          { path: 'elements.csv', data: strToU8(writeElementsCsv(s, readElementRecords(ctx.project), bd)) },
        ];
      },
    });
    api.modules.add({ id: 'breakdown', label: 'Breakdown' });
    api.routes.add({ id: 'breakdown.routes', order: 1, groups: [{ base: '/api', access: 'authenticated', routes: () => exportRoutes(api.services) }] });
  },
};
