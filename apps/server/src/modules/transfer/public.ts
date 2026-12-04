import * as Y from 'yjs';
import { db } from '../../db.js';
import { embedPortableAssets, planPortableAssets } from '../../core/modules/portableAssets.js';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { collectProductionGarbage, allLines, rememberLineMapping, sourceLineMapping, replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { collectCarried, extractCarried, restoreCarried, needsCarriedRestore } from '@inkwell/shared/kernel';
import { EXPORT_FORMATS, exportText, writeDocx, type ExportFormat } from '@inkwell/shared/modules/transfer';
import { projectAccess, writeUser, type Env } from '../../auth.js';
import { advanceDocumentGeneration, generationFor, notifyDocumentReplacement, readDoc, replacedDocsSince, saveState, withDoc, withDocumentPair } from '../../collab.js';
import { createDocument, insertDocumentRecord, docAccess, writeDocAccess, validParent } from '../../kernel/document/repository.js';
import { safeFile } from '../../kernel/document/downloadName.js';
import { logUpdate } from '../../kernel/sync/updates.js';
import { jsonText, readMind } from '../../safeJson.js';
import { commentsFor, exportPdf, loadFonts } from '#modules/pdf';
import { packageExtension, writeProductionPackage } from './productionPackage.js';
import { formParent, parseUpload, uploadedFile } from './upload.js';

export const transferRoutes = new Hono<Env>();

function parseContributions(script: ReturnType<typeof ydocToScript>, filename: string) {
  try { return extractCarried(script); }
  catch (error) { throw new HTTPException(422, { message: filename + ': ' + (error as Error).message }); }
}

function collectCarriedOr422(ctx: Parameters<typeof collectCarried>[0]) {
  try { return collectCarried(ctx); }
  catch (error) { throw new HTTPException(422, { message: (error as Error).message || 'Repair invalid document data before exporting.' }); }
}

function restoreCarriedOr422(
  ctx: Parameters<typeof restoreCarried>[0],
  values: Parameters<typeof restoreCarried>[1],
  mode: Parameters<typeof restoreCarried>[2],
  filename: string,
) {
  try { return restoreCarried(ctx, values, mode); }
  catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(422, { message: filename + ': ' + (error as Error).message });
  }
}

function clearImportedLineIds(project: Y.Doc, docId: string) {
  const map = project.getMap<string>('importedLineIds');
  project.transact(() => {
    for (const entry of map.keys()) {
      try {
        const parsed: unknown = JSON.parse(entry);
        if (Array.isArray(parsed) && parsed.length === 2 && parsed[0] === docId) map.delete(entry);
      } catch {
        // Ignore malformed entries.
      }
    }
  });
}

function recordImportedLineIds(project: Y.Doc, docId: string, script: ReturnType<typeof ydocToScript>) {
  const mapping = sourceLineMapping(script);
  if (!mapping?.size) return;
  const map = project.getMap<string>('importedLineIds');
  project.transact(() => {
    for (const [origId, finalId] of mapping) {
      const entry = JSON.stringify([docId, origId]);
      if (origId && finalId && map.get(entry) !== finalId) map.set(entry, finalId);
    }
  });
}

transferRoutes.get('/projects/:id/sync-replacements', (c) => {
  const pid = c.req.param('id');
  projectAccess(pid, c.get('user'), c.get('session'));
  const since = c.req.query('since') ?? '0';
  const name = 'project:' + pid;
  return c.json({
    generation: generationFor(name),
    replacedDocs: replacedDocsSince(name, since),
  });
});

transferRoutes.post('/projects/:id/import', async (c) => {
  const pid = c.req.param('id');
  projectAccess(pid, c.get('user'), c.get('session'), 'editor');
  const { form, file } = await uploadedFile(c);
  try { validParent(pid, form.get('parentId')); } catch (e) {
    throw new HTTPException(400, { message: `${file.name}: ${(e as Error).message}` });
  }
  const editor = () => {
    const user = writeUser(c);
    projectAccess(pid, user, c.get('session'), 'editor');
    return user;
  };
  editor();
  const data = new Uint8Array(await file.arrayBuffer());
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'md' || ext === 'markdown') {
    const d = createDocument(pid, 'notes', file.name.replace(/\.[^.]+$/, ''), formParent(form), editor(), new TextDecoder().decode(data));
    return c.json({ document: d });
  }
  const script = await parseUpload(file.name, data);
  const carried = parseContributions(script, file.name);
  const assets = await planPortableAssets(pid, script, carried);
  const title = script.meta.titlePage?.title;
  const name = ((typeof title === 'string' && title.trim()) || file.name.replace(/\.[^.]+$/, '') || 'Imported script').slice(0, 200);
  const hasCarried = needsCarriedRestore(script, carried);
  const hasLineMap = (sourceLineMapping(script)?.size ?? 0) > 0;
  if (assets.present || hasCarried || hasLineMap) {
    const user = c.get('user');
    const document = await withDoc('project:' + pid, user, live => {
      editor();
      const staged = new Y.Doc({ gcFilter: collectProductionGarbage }), scriptDoc = new Y.Doc();
      try {
        Y.applyUpdate(staged, Y.encodeStateAsUpdate(live));
        const vector = Y.encodeStateVector(staged);
        const { row, update } = db.transaction(() => {
          const row = insertDocumentRecord(pid, 'script', name, formParent(form));
          if (assets.present || hasCarried) {
            restoreCarriedOr422({ project: staged, docId: row.id, script }, assets.present ? assets.values : carried, 'merge', file.name);
          }
          recordImportedLineIds(staged, row.id, script);
          replaceScriptInYdoc(scriptDoc, script);
          assets.store();
          const scriptName = 'doc:' + row.id;
          saveState(scriptName, scriptDoc);
          logUpdate(scriptName, Y.encodeStateAsUpdate(scriptDoc), user.id);
          saveState('project:' + pid, staged);
          return { row, update: Y.encodeStateAsUpdate(staged, vector) };
        }).immediate();
        Y.applyUpdate(live, update);
        return row;
      } catch (error) { assets.cleanup(); throw error; }
      finally { staged.destroy(); scriptDoc.destroy(); }
    });
    return c.json({ document, elements: script.blocks.length });
  }
  return c.json({ document: createDocument(pid, 'script', name, formParent(form), editor(), script), elements: script.blocks.length });
});

// Final Draft allocates fresh line IDs. In-place imports retain identities
// explicitly carried by the file when those identities exist in this script
// directly or via prior importedLineIds provenance.
function retainSourceLines(
  script: ReturnType<typeof ydocToScript>,
  previous: ReturnType<typeof ydocToScript>,
  projectDoc: Y.Doc,
  docId: string,
) {
  const origMapping = sourceLineMapping(script);
  if (!origMapping || origMapping.size === 0) return;
  const mapping = new Map(origMapping);
  const used = new Set(script.blocks.map(block => block.id));
  const lines = new Map(Array.from(allLines(script), line => [line.id, line]));
  for (const id of lines.keys()) used.add(id);
  const prevIds = new Set(Array.from(allLines(previous), line => line.id));
  const importedLines = projectDoc.getMap<string>('importedLineIds');
  for (const [origId, parsedId] of origMapping) {
    const line = lines.get(parsedId);
    if (!line) continue;
    const mappedPrev = importedLines.get(JSON.stringify([docId, origId]));
    const targetId = prevIds.has(origId)
      ? origId
      : typeof mappedPrev === 'string' && prevIds.has(mappedPrev)
        ? mappedPrev
        : null;
    if (!targetId || used.has(targetId)) continue;
    const anchor = script.meta.lockedPages?.anchors.find(anchor => anchor.blockId === line.id);
    if (anchor) anchor.blockId = targetId;
    line.id = targetId;
    mapping.set(origId, targetId);
    used.add(targetId);
  }
  rememberLineMapping(script, mapping);
}

transferRoutes.post('/docs/:id/import', async (c) => {
  const { doc } = docAccess(c, c.req.param('id'), 'editor');
  const rawMode = c.req.query('mode');
  if (rawMode !== undefined && rawMode !== 'restore' && rawMode !== 'merge') {
    throw new HTTPException(400, { message: 'Import mode must be "merge" or "restore".' });
  }
  const { file } = await uploadedFile(c);
  writeDocAccess(c, doc.id, 'editor');
  const script = await parseUpload(file.name, new Uint8Array(await file.arrayBuffer()));
  const carried = parseContributions(script, file.name);
  const assets = await planPortableAssets(doc.project_id, script, carried);
  const mode = rawMode === 'restore' ? 'replace' : 'merge';
  const scriptName = 'doc:' + doc.id;
  const projectName = 'project:' + doc.project_id;
  await withDocumentPair(projectName, scriptName, c.get('user'), (liveProject, liveScript) => {
    writeDocAccess(c, doc.id, 'editor');
    retainSourceLines(script, ydocToScript(liveScript), liveProject, doc.id);
    const stagedProject = new Y.Doc({ gcFilter: collectProductionGarbage }), stagedScript = new Y.Doc();
    try {
      Y.applyUpdate(stagedProject, Y.encodeStateAsUpdate(liveProject));
      Y.applyUpdate(stagedScript, Y.encodeStateAsUpdate(liveScript));
      const projectVector = Y.encodeStateVector(stagedProject);
      const scriptVector = Y.encodeStateVector(stagedScript);
      if (mode === 'replace') clearImportedLineIds(stagedProject, doc.id);
      if (needsCarriedRestore(script, assets.values)) {
        restoreCarriedOr422({ project: stagedProject, docId: doc.id, script, inPlace: true }, assets.values, mode, file.name);
      }
      recordImportedLineIds(stagedProject, doc.id, script);
      replaceScriptInYdoc(stagedScript, script);
      const [projectGeneration, scriptGeneration] = db.transaction(() => {
        assets.store();
        saveState(projectName, stagedProject);
        saveState(scriptName, stagedScript);
        return [
          advanceDocumentGeneration(projectName, doc.id),
          advanceDocumentGeneration(scriptName, doc.id),
        ];
      }).immediate();
      Y.applyUpdate(liveProject, Y.encodeStateAsUpdate(stagedProject, projectVector));
      Y.applyUpdate(liveScript, Y.encodeStateAsUpdate(stagedScript, scriptVector));
      notifyDocumentReplacement(projectName, projectGeneration);
      notifyDocumentReplacement(scriptName, scriptGeneration);
    } catch (error) {
      assets.cleanup();
      throw error;
    } finally {
      stagedProject.destroy();
      stagedScript.destroy();
    }
  });
  return c.json({ ok: true, elements: script.blocks.length });
});

transferRoutes.get('/docs/:id/export/:format', async (c) => {
  const { doc } = docAccess(c, c.req.param('id'));
  const requested = c.req.param('format');
  if (requested === 'production-package') {
    if (doc.kind !== 'script') throw new HTTPException(400, { message: 'Choose a script to export a production package.' });
    const source = readDoc('doc:' + doc.id);
    const project = readDoc('project:' + doc.project_id);
    try {
      const script = collectCarriedOr422({ project, docId: doc.id, script: ydocToScript(source) });
      const archive = writeProductionPackage(embedPortableAssets(doc.project_id, script));
      return new Response(new Uint8Array(archive), { headers: {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="' + safeFile(doc.name) + packageExtension + '"',
      } });
    } finally { source.destroy(); project.destroy(); }
  }
  const format = requested as ExportFormat;
  const meta = EXPORT_FORMATS.find((f) => f.id === format);
  if (!meta) throw new HTTPException(400, { message: 'Unknown format' });
  const y = readDoc(`doc:${doc.id}`);
  if (doc.kind === 'notes') return new Response(y.getText('md').toString(), { headers: { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${safeFile(doc.name)}.md"` } });
  if (doc.kind === 'mindmap') return new Response(jsonText(readMind(y), 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${safeFile(doc.name)}.json"` } });
  const script = ydocToScript(y);
  const fname = `${safeFile(doc.name)}.${meta.ext}`;
  let body: Uint8Array | string;
  if (format === 'pdf') {
    body = await exportPdf(script, { fonts: loadFonts(), includeNotes: c.req.query('notes') === '1', comments: c.req.query('notes') === '1' ? commentsFor(doc.id) : [], watermark: c.req.query('watermark') || undefined, password: c.req.query('password') || undefined });
  } else if (format === 'docx') body = writeDocx(script);
  // Inkwell JSON and Final Draft carry the breakdown kept outside the text
  else if (format === 'json' || format === 'fdx') {
    const project = readDoc('project:' + doc.project_id);
    try { body = exportText(embedPortableAssets(doc.project_id, collectCarriedOr422({ project, docId: doc.id, script })), format); }
    finally { project.destroy(); }
  }
  else body = exportText(script, format);
  return new Response(body as unknown as BodyInit, { headers: { 'content-type': meta.mime + (typeof body === 'string' ? '; charset=utf-8' : ''), 'content-disposition': `attachment; filename="${encodeURIComponent(fname)}"` } });
});
