import { writeUser } from '../../auth.js';
import { privateShareHeaders } from '../../core/modules/api.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { productionId } from '@inkwell/shared/kernel';
import { callSheetCsv, callSheetPdf, memberRoster, publicCallSheet, type PublicCallSheet } from '@inkwell/shared/modules/call-sheets';
import { readObject } from '../../body.js';
import type { Env, ServerServices } from '../../core/modules/api.js';
import { exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { activeDay, digest, getRelease, gone, liveSheetsIndex, newToken, publish, releasePayload, releaseSummary, sheetFor, type Release } from './release.js';
import { callSheetArchive, restoreArchive } from './archive.js';
import { configuredWeather, createWeather } from './weather.js';

async function requestBody(c: Context<Env>, max = 16_384) {
  const reader = c.req.raw.body?.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  if (reader) try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new HTTPException(413, { message: 'Call sheet request is too large.' });
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  return readObject({ req: { json: async () => JSON.parse(text + decoder.decode()) } }, true);
}
const headers = (c: Context) => {
  for (const [name, value] of Object.entries(privateShareHeaders)) c.header(name, value);
};

async function pdf(c: Context, view: PublicCallSheet, roster?: string[], notes?: string[]) {
  const fonts = process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
  try {
    const bytes = await callSheetPdf(view, file => readFileSync(join(fonts, file)), roster, notes);
    c.header('Content-Disposition', 'attachment; filename="call-sheet.pdf"');
    c.header('Content-Type', 'application/pdf');
    return c.body(new Uint8Array(bytes));
  } catch {
    throw new HTTPException(503, { message: 'Could not render the call sheet PDF. Check that the instance has its production fonts installed.' });
  }
}

export function memberRoutes(services: ServerServices) {
  const { db, projectAccess, readDoc } = services;
  const routes = new Hono<Env>();
  const forecast = createWeather(configuredWeather());
  // The adapter configuration is fixed for this server instance. A new instance invalidates previews.
  const configRevision = crypto.randomUUID();
  const access = (c: Context<Env>, level: 'viewer' | 'editor', write = false) => {
    headers(c);
    return projectAccess(c.req.param('id')!, write ? writeUser(c) : c.get('user'), c.get('session'), level).project.id;
  };
  routes.get('/projects/:id/callsheets/archive', c => {
    const id = access(c, 'viewer');
    validateExportOptions(c.req, []);
    const project = readDoc('project:' + id);
    try {
      let archive;
      try { archive = callSheetArchive(services, project, id); }
      catch (error) { throw error instanceof HTTPException ? error : new HTTPException(422, { message: (error as Error).message }); }
      c.header('Content-Disposition', 'attachment; filename="call-sheets.json"');
      return c.json(archive);
    } finally { project.destroy(); }
  });
  routes.post('/projects/:id/callsheets/archive', async c => {
    const id = access(c, 'editor');
    const check = () => projectAccess(id, writeUser(c), c.get('session'), 'owner');
    check();
    const raw = await requestBody(c, 64 * 1024 * 1024);
    check();
    await restoreArchive(services, id, c.get('user'), check, raw);
    return c.json({ ok: true });
  });
  routes.get('/projects/:id/callsheets/weather/configuration', c => {
    access(c, 'editor');
    return c.json({ configRevision });
  });
  routes.post('/projects/:id/callsheets/weather', async c => {
    access(c, 'editor');
    const body = await requestBody(c);
    const id = access(c, 'editor', true);
    const result = await forecast(id, body);
    access(c, 'editor', true);
    return c.json({ ...result, configRevision });
  });
  routes.get('/projects/:id/callsheets/releases', c => {
    const id = access(c, 'viewer');
    validateExportOptions(c.req, []);
    const count = db.prepare('SELECT COUNT(*) AS count FROM call_sheet_releases WHERE projectId = ?').get(id) as { count: number };
    const releases = db.prepare(`SELECT id, sheetId, revision, createdAt, copied, archived
      FROM call_sheet_releases WHERE projectId = ? AND archived = 0 AND copied = 0 ORDER BY createdAt DESC LIMIT 100`).all(id) as Release[];
    return c.json({ ...count, releases: releases.map(releaseSummary) });
  });
  routes.get('/projects/:id/callsheets/:sheetId/releases', c => {
    const id = access(c, 'viewer');
    const rows = db.prepare('SELECT id, sheetId, revision, createdAt, copied, archived FROM call_sheet_releases WHERE projectId = ? AND sheetId = ? ORDER BY revision DESC')
      .all(id, c.req.param('sheetId')) as Release[];
    return c.json({ releases: rows.map(releaseSummary) });
  });
  routes.post('/projects/:id/callsheets/:sheetId/publish', async c => {
    access(c, 'editor');
    const body = await requestBody(c);
    const id = access(c, 'editor', true);
    return c.json({ release: releaseSummary(publish(services, id, c.req.param('sheetId'), c.get('user').id, body)) });
  });
  routes.post('/projects/:id/callsheets/releases/:releaseId/grants', async c => {
    access(c, 'editor');
    const body = await requestBody(c);
    const id = access(c, 'editor', true);
    const release = getRelease(services, id, c.req.param('releaseId'));
    if (release.copied || release.archived) throw gone();
    const sheet = releasePayload(release), project = readDoc('project:' + id);
    try { if (!activeDay(project, sheetFor(project, sheet.id)) || !activeDay(project, sheet)) throw gone(); }
    finally { project.destroy(); }
    const { recipientId = null, expiresAt = null } = body;
    if ((recipientId !== null && (!productionId(recipientId) || !sheet.recipients.some(row => row.id === recipientId))) ||
      (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Date.now() || expiresAt > Date.now() + 3_650 * 86_400_000))) {
      throw new HTTPException(422, { message: 'Choose a recipient from this release and a future expiry.' });
    }
    const token = newToken(), grantId = crypto.randomUUID();
    db.prepare('INSERT INTO call_sheet_grants (id, tokenHash, projectId, releaseId, recipientId, kind, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(grantId, digest(token), id, release.id, recipientId, recipientId === null ? 'call-sheet-general' : 'call-sheet-recipient', expiresAt);
    return c.json({ grant: { id: grantId, url: '/call-sheet/' + token, expiresAt, recipientId } });
  });
  routes.get('/projects/:id/callsheets/releases/:releaseId/grants', c => {
    const id = access(c, 'editor');
    const release = getRelease(services, id, c.req.param('releaseId'));
    return c.json({ grants: db.prepare(`SELECT id, recipientId, kind, expiresAt FROM call_sheet_grants
      WHERE projectId = ? AND releaseId = ? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt > ?)`).all(id, release.id, Date.now()) });
  });
  routes.delete('/projects/:id/callsheets/grants/:grantId', c => {
    const id = access(c, 'editor', true);
    const result = db.prepare('UPDATE call_sheet_grants SET revokedAt = ? WHERE projectId = ? AND id = ? AND revokedAt IS NULL')
      .run(Date.now(), id, c.req.param('grantId'));
    if (!result.changes) throw gone();
    return c.json({ ok: true });
  });
  routes.delete('/projects/:id/callsheets/releases/:releaseId', c => {
    const id = access(c, 'editor', true), release = getRelease(services, id, c.req.param('releaseId'));
    db.transaction(() => {
      db.prepare('UPDATE call_sheet_releases SET archived = 1 WHERE id = ?').run(release.id);
      db.prepare('UPDATE call_sheet_grants SET revokedAt = ? WHERE releaseId = ? AND revokedAt IS NULL').run(Date.now(), release.id);
    })();
    return c.json({ ok: true });
  });
  routes.get('/projects/:id/callsheets/:sheetId/export/:format', async c => {
    const id = access(c, 'viewer'), { sheetId, format } = c.req.param();
    validateExportOptions(c.req, format === 'recipients.csv' ? ['personal'] : []);
    const project = readDoc('project:' + id);
    try {
      const sheet = sheetFor(project, sheetId);
      if (format === 'pdf') return await pdf(c, publicCallSheet(sheet, null, null)!, memberRoster(sheet), [sheet.privateNotes, ...sheet.warnings]);
      if (format !== 'recipients.csv' && format !== 'locations.csv') throw gone();
      c.header('Content-Disposition', `attachment; filename="call-sheet-${format}"`);
      c.header('Content-Type', 'text/csv; charset=utf-8');
      return c.body(callSheetCsv(sheet, format === 'recipients.csv' ? 'recipients' : 'locations', exportFlag(c.req, 'personal')));
    } finally { project.destroy(); }
  });
  routes.get('/projects/:id/callsheets/releases/:releaseId/:format', async c => {
    const id = access(c, 'viewer'), { releaseId, format } = c.req.param();
    validateExportOptions(c.req, []);
    const release = getRelease(services, id, releaseId), sheet = releasePayload(release);
    if (format === 'snapshot') return c.json({ release: releaseSummary(release), sheet });
    if (format === 'general.pdf') return pdf(c, publicCallSheet(sheet, release.revision, null)!);
    if (format === 'pdf') return pdf(c, publicCallSheet(sheet, release.revision, null)!, memberRoster(sheet), [sheet.privateNotes, ...sheet.warnings]);
    throw gone();
  });
  routes.get('/projects/:id/callsheets/releases/:releaseId/recipient/:recipientId/pdf', async c => {
    const id = access(c, 'viewer'), { releaseId, recipientId } = c.req.param();
    validateExportOptions(c.req, []);
    const release = getRelease(services, id, releaseId);
    const view = publicCallSheet(releasePayload(release), release.revision, recipientId);
    if (!view) throw gone();
    return pdf(c, view);
  });
  return routes;
}

export function publicRoutes(services: ServerServices) {
  const routes = new Hono();
  const lookup = () => services.db.prepare(`SELECT g.projectId, g.releaseId, g.recipientId, g.kind
    FROM call_sheet_grants g
    JOIN projects p ON p.id = g.projectId
    JOIN call_sheet_releases r ON r.id = g.releaseId AND r.projectId = g.projectId
    JOIN public_project_resources sheet ON sheet.project_id = g.projectId
      AND sheet.namespace = '${liveSheetsIndex}' AND sheet.resource_id = 'sheet:' || r.sheetId
    JOIN public_project_resources day ON day.project_id = g.projectId
      AND day.namespace = '${liveSheetsIndex}' AND day.resource_id = 'day:' || r.dayId
    WHERE g.tokenHash = ? AND p.deleted = 0 AND g.revokedAt IS NULL AND (g.expiresAt IS NULL OR g.expiresAt > ?)
      AND r.archived = 0 AND r.copied = 0`);
  routes.get('/callsheets/:token/:format', async c => {
    headers(c);
    const { token, format } = c.req.param();
    try {
      if (format !== 'view' && format !== 'pdf') throw gone();
      const grant = /^[A-Za-z0-9_-]{43}$/.test(token) ? lookup().get(digest(token), Date.now()) as {
        projectId: string; releaseId: string; recipientId: string | null; kind: string;
      } | undefined : undefined;
      if (!grant) throw gone();
      const release = getRelease(services, grant.projectId, grant.releaseId);
      if (grant.kind !== (grant.recipientId === null ? 'call-sheet-general' : 'call-sheet-recipient')) throw gone();
      validateExportOptions(c.req, []);
      const sheet = releasePayload(release);
      const view = publicCallSheet(sheet, release.revision, grant.recipientId);
      if (!view) throw gone();
      return format === 'view' ? c.json({ kind: grant.kind, data: view }) : await pdf(c, view);
    } catch (error) {
      if (error instanceof HTTPException && (error.status === 404 || error.status === 422)) return c.json({ error: gone().message }, 404);
      throw error;
    }
  });
  return routes;
}
