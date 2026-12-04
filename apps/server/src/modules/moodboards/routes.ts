import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Doc } from 'yjs';
import { Hono, type Context, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import sharp from 'sharp';
import { canonicalJson, productionId, ydocToScript } from '@inkwell/shared/kernel';
import {
  maxBoardCards, moodBoardReleaseVersion, moodCsv, moodPdf, moodSources, moodView, projectMoodBoards, type MoodViewCard,
} from '@inkwell/shared/modules/moodboards';
import type { ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import { writeUser } from '../../auth.js';
import { readBytes, readObject } from '../../body.js';
import { saveState } from '../../collab.js';
import { privateShareHeaders, type Env, type ServerServices } from '../../core/modules/api.js';
import { exportFlag, validateExportOptions } from '../../kernel/http/exportFlags.js';
import { digest, newToken, validReleaseToken } from '../../kernel/http/releaseTokens.js';
import { publicProjectThumbnail, readProjectMediaBytes } from '../production-media/index.js';
import { moodArchive, moodArchiveLimit, restoreMoodZip } from './archive.js';

export const liveBoardsIndex = 'moodboards.public-boards';
const gone = () => new HTTPException(404, { message: 'This mood board is unavailable.' });
const invalid = (message: string) => new HTTPException(422, { message });

function headers(c: Context) {
  for (const [key, value] of Object.entries(privateShareHeaders)) c.header(key, value);
}

function scriptsFor(services: ServerServices, projectId: string, ids: ReadonlySet<string>) {
  const sources = new Map<string, ScheduleSource>();
  const lookup = services.db.prepare("SELECT name FROM documents WHERE project_id = ? AND id = ? AND deleted = 0 AND kind = 'script'");
  for (const id of ids) {
    const row = lookup.get(projectId, id) as { name: string } | undefined;
    if (!row) continue;
    const doc = services.readDoc('doc:' + id);
    try { sources.set(id, { name: row.name, script: ydocToScript(doc) }); }
    catch { sources.set(id, { name: row.name }); }
    finally { doc.destroy(); }
  }
  return sources;
}

function projectView(services: ServerServices, project: Doc, projectId: string, boardId: string,
  selected: ReadonlySet<string> | undefined, targets: boolean) {
  const projection = projectMoodBoards(project);
  if (projection.blocked) throw invalid('Repair oversized Mood Boards data first.');
  let board = projection.byBoard.get(boardId);
  if (!board?.exists) throw gone();
  if (board.overflow) throw invalid('Reduce this mood board to 2,000 cards before exporting it.');
  if (targets) {
    const ids = new Set(board.links.flatMap(link => link.target?.kind === 'scene' ? [link.target.docId] : []));
    const sources = moodSources(project, scriptsFor(services, projectId, ids), true);
    board = projectMoodBoards(project, sources.resolve).byBoard.get(boardId)!;
  }
  const view = moodView(board, id => !!readProjectMediaBytes(services.db, projectId, id, 'thumb'), selected, targets);
  if (selected && selected.size !== view.cards.length) throw invalid('One or more selected cards are unavailable.');
  const version = moodBoardReleaseVersion(board, selected ?? new Set(view.cards.map(card => card.id)), targets);
  return { view, basis: digest(canonicalJson([view, version])) };

}

function selection(value: unknown, status: 400 | 422) {
  if (!Array.isArray(value) || !value.length || value.length > maxBoardCards || !value.every(productionId) ||
    new Set(value).size !== value.length) throw new HTTPException(status, { message: 'Choose distinct cards from this board.' });
  return new Set<string>(value);
}

function options(req: HonoRequest) {
  validateExportOptions(req, ['cards', 'targets']);
  const targetLabels = exportFlag(req, 'targets');
  const input = req.queries('cards');
  if (!input) return { selected: undefined, targetLabels };
  try {
    if (input.length !== 1 || input[0].length > 100_000) throw new Error();
    return { selected: selection(JSON.parse(input[0]), 400), targetLabels };
  } catch { throw new HTTPException(400, { message: 'Choose distinct cards from this board.' }); }
}

async function renderImage(services: ServerServices, projectId: string, card: MoodViewCard) {
  const bytes = card.assetId && readProjectMediaBytes(services.db, projectId, card.assetId, 'thumb');
  if (!bytes) return null;
  try {
    const image = sharp(bytes, { limitInputPixels: 480 * 480, failOn: 'warning' }).timeout({ seconds: 4 });
    if (card.crop) {
      const { width, height } = await image.metadata();
      if (!width || !height) return null;
      const left = Math.min(width - 1, Math.max(0, Math.floor(card.crop.x * width)));
      const top = Math.min(height - 1, Math.max(0, Math.floor(card.crop.y * height)));
      const cropWidth = Math.min(width - left, Math.max(1, Math.round(card.crop.w * width)));
      const cropHeight = Math.min(height - top, Math.max(1, Math.round(card.crop.h * height)));
      image.extract({ left, top, width: cropWidth, height: cropHeight });
    }
    return await image.flatten({ background: '#ffffff' }).jpeg().toBuffer();
  } catch { return null; }
}

export function memberRoutes(services: ServerServices) {
  const { db, projectAccess, readDoc } = services;
  const app = new Hono<Env>();
  const root = '/projects/:id/moodboards' as const;
  const check = (c: Context<Env>, role: 'viewer' | 'editor' | 'owner', write = false) => {
    headers(c);
    const id = c.req.param('id')!;
    projectAccess(id, write ? writeUser(c) : c.get('user'), c.get('session'), role);
    return id;
  };
  app.get(root + '/archive', c => {
    const id = check(c, 'viewer');
    validateExportOptions(c.req, []);
    const project = readDoc('project:' + id);
    try {
      let zip: Uint8Array;
      try { zip = moodArchive(services, project, id); }
      catch (error) {
        if (error instanceof HTTPException) throw error;
        throw invalid((error as Error).message || 'Repair invalid Mood Boards data before exporting.');
      }
      c.header('Content-Disposition', 'attachment; filename="mood-boards.zip"');
      c.header('Content-Type', 'application/zip');
      return c.body(new Uint8Array(zip));
    } finally { project.destroy(); }
  });
  app.post(root + '/archive', async c => {
    const id = check(c, 'owner', true);
    validateExportOptions(c.req, []);
    const bytes = await readBytes(c.req.raw, moodArchiveLimit + 4 * 1024 * 1024);
    check(c, 'owner', true);
    await restoreMoodZip(services, id, writeUser(c), () => check(c, 'owner', true), bytes);
    return c.json({ ok: true });
  });
  app.get(root + '/:boardId/export/:format', async c => {
    const id = check(c, 'viewer');
    const boardId = c.req.param('boardId')!, format = c.req.param('format')!;
    if (!['csv', 'pdf', 'preview'].includes(format)) throw gone();
    const { selected, targetLabels } = options(c.req);
    const project = readDoc('project:' + id);
    let projected;
    try { projected = projectView(services, project, id, boardId, selected, targetLabels); }
    finally { project.destroy(); }
    const { view, basis } = projected;
    if (format === 'preview') return c.json({ data: view, basis });
    c.header('Content-Disposition', 'attachment; filename="mood-board.' + format + '"');
    if (format === 'csv') {
      c.header('Content-Type', 'text/csv; charset=utf-8');
      return c.body(moodCsv(view));
    }
    const fonts = process.env.FONTS_DIR || join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
    const pdf = await moodPdf(view, file => readFileSync(join(fonts, file)), card => renderImage(services, id, card));
    check(c, 'viewer', true);
    c.header('Content-Type', 'application/pdf');
    return c.body(new Uint8Array(pdf));
  });
  app.post(root + '/:boardId/releases', async c => {
    const id = check(c, 'editor', true), boardId = c.req.param('boardId')!;
    validateExportOptions(c.req, []);
    const bytes = await readBytes(c.req.raw, 512 * 1024);
    check(c, 'editor', true);
    const body = await readObject({ req: { json: async () => JSON.parse(new TextDecoder().decode(bytes)) } }, true);
    check(c, 'editor', true);
    const { basis, cards, targets, rights, expiresAt = null } = body;
    if (Object.keys(body).some(key => !['basis', 'cards', 'targets', 'rights', 'expiresAt'].includes(key)) ||
      typeof basis !== 'string' || !/^[a-f\d]{64}$/.test(basis) || typeof targets !== 'boolean' || rights !== true ||
      (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Date.now() || expiresAt > Date.now() + 3650 * 86_400_000))) {
      throw invalid('Preview the selection, confirm image rights and choose a future expiry.');
    }
    const selected = selection(cards, 422);
    const result = await services.withDoc('project:' + id, writeUser(c), project => {
      check(c, 'editor', true);
      const { view, basis: currentBasis } = projectView(services, project, id, boardId, selected, targets);
      const payload = canonicalJson(view);
      if (currentBasis !== basis) throw new HTTPException(409, { message: 'The board changed. Preview it again.' });
      const blocked = view.cards.filter(card => card.kind === 'image' &&
        (card.availability !== 'available' || (!card.decorative && !card.alt.trim())));
      if (blocked.length) throw invalid('Finish, describe or exclude these images: ' + blocked.map(card => card.title || card.id).join(', '));
      if (payload.length > 8 * 1024 * 1024) throw new HTTPException(413, { message: 'Select fewer cards for this release.' });
      const releaseId = crypto.randomUUID(), grantId = crypto.randomUUID(), token = newToken(), now = Date.now();
      db.transaction(() => {
        saveState('project:' + id, project);
        db.prepare('INSERT INTO mood_board_releases VALUES (?, ?, ?, ?, ?, ?)').run(releaseId, id, boardId, now, payload, digest(payload));
        const insertMedia = db.prepare('INSERT INTO mood_board_release_assets VALUES (?, ?)');
        const assets = new Set(view.cards.flatMap(card => card.kind === 'image' && card.assetId ? [card.assetId] : []));
        for (const assetId of assets) insertMedia.run(releaseId, assetId);
        db.prepare('INSERT INTO mood_board_grants VALUES (?, ?, ?, ?, ?, NULL)').run(grantId, digest(token), id, releaseId, expiresAt);
      }).immediate();
      return { releaseId, grantId, url: '/mood-board/' + token, expiresAt };
    });
    return c.json(result, 201);
  });
  app.get(root + '/:boardId/releases', c => {
    const id = check(c, 'editor');
    validateExportOptions(c.req, []);
    return c.json({ grants: db.prepare(`SELECT g.id, g.expires_at AS expiresAt, r.created_at AS createdAt
      FROM mood_board_grants g JOIN mood_board_releases r ON r.id = g.release_id
      WHERE g.project_id = ? AND r.board_id = ? AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)
      ORDER BY r.created_at DESC`).all(id, c.req.param('boardId'), Date.now()) });
  });
  app.delete(root + '/grants/:grantId', c => {
    const id = check(c, 'editor', true);
    validateExportOptions(c.req, []);
    if (!db.prepare('UPDATE mood_board_grants SET revoked_at = ? WHERE project_id = ? AND id = ? AND revoked_at IS NULL')
      .run(Date.now(), id, c.req.param('grantId')).changes) throw gone();
    return c.json({ ok: true });
  });
  return app;
}

export function publicRoutes({ db }: ServerServices) {
  const app = new Hono();
  const sql = `SELECT r.id, r.project_id FROM mood_board_grants g
    JOIN projects p ON p.id = g.project_id AND p.deleted = 0
    JOIN mood_board_releases r ON r.id = g.release_id AND r.project_id = g.project_id
    JOIN public_project_resources b ON b.project_id = g.project_id AND b.namespace = ? AND b.resource_id = r.board_id
    WHERE g.token_hash = ? AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)`;
  function lookup(token: string) {
    return validReleaseToken(token) ? db.prepare(sql).get(liveBoardsIndex, digest(token), Date.now()) as
      { id: string; project_id: string } | undefined : undefined;
  }
  const unavailable = (c: Context) => c.json({ error: gone().message }, 404);
  app.get('/moodboards/:token/view', c => {
    headers(c);
    validateExportOptions(c.req, []);
    const release = lookup(c.req.param('token'));
    if (!release) return unavailable(c);
    const stored = db.prepare('SELECT payload, payload_hash FROM mood_board_releases WHERE id = ?').get(release.id) as
      { payload: string; payload_hash: string } | undefined;
    if (!stored || digest(stored.payload) !== stored.payload_hash) return unavailable(c);
    try { return c.json({ kind: 'mood-board', data: JSON.parse(stored.payload) }); }
    catch { return unavailable(c); }
  });
  app.get('/moodboards/:token/media/:assetId', c => {
    headers(c);
    const release = lookup(c.req.param('token')), asset = c.req.param('assetId');
    if (!release || [...new URL(c.req.url).searchParams].length ||
      !db.prepare('SELECT 1 FROM mood_board_release_assets WHERE release_id = ? AND asset_id = ?').get(release.id, asset)) {
      return unavailable(c);
    }
    try { return publicProjectThumbnail(db, release.project_id, asset); }
    catch (error) {
      if (error instanceof HTTPException && error.status === 404) return unavailable(c);
      throw error;
    }
  });
  return app;
}
