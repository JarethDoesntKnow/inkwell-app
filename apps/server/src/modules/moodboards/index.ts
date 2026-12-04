import { HTTPException } from 'hono/http-exception';
import { productionLimits, retainedAttachmentIds } from '@inkwell/shared/kernel';
import {
  collectMoodBoards, duplicateMoodBoards, moodSources, projectMoodBoards,
} from '@inkwell/shared/modules/moodboards';
import { privateShareHeaders, type ServerModule } from '../../core/modules/api.js';
import { registerMediaRetainer } from '../production-media/index.js';
import { isMoodText, moodGuard } from './guard.js';
import { liveBoardsIndex, memberRoutes, publicRoutes } from './routes.js';

export const module: ServerModule = {
  id: 'moodboards',
  requires: ['production-media'],
  register(api) {
    const { services } = api;
    api.modules.add({ id: 'moodboards', label: 'Mood Boards' });
    api.migrations.add({ id: 'moodboards.publication', version: 1, up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS mood_board_releases (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        board_id TEXT NOT NULL, created_at INTEGER NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mood_board_release_assets (
        release_id TEXT NOT NULL REFERENCES mood_board_releases(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES production_media(id) ON DELETE RESTRICT,
        PRIMARY KEY (release_id, asset_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS mood_board_grants (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        release_id TEXT NOT NULL REFERENCES mood_board_releases(id) ON DELETE CASCADE,
        expires_at INTEGER, revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS mood_board_project_grants ON mood_board_grants(project_id, release_id);
      `);
    } });
    api.validators.add({ id: 'moodboards.guard', kind: 'project', beforeUpdate: moodGuard(services),
      isTextRoot: isMoodText, maxTextLength: productionLimits.hardStoredNote });
    for (const kind of ['script', 'notes', 'mindmap', 'comments', 'chat'] as const) {
      api.validators.add({ id: 'moodboards.scope.' + kind, kind, beforeUpdate: moodGuard(services, false) });
    }
    api.projectResources.add({ id: liveBoardsIndex, collect: doc => doc.share.has('mbBoards') ? projectMoodBoards(doc).boards.map(board => board.id) : [] });
    api.publicPages.add({ id: 'moodboards.public', path: '/mood-board/:token', headers: privateShareHeaders });
    registerMediaRetainer({
      id: 'moodboards.cards-and-releases',
      *collect({ db, projectId, project }) {
        yield* retainedAttachmentIds(project, 'mbCards');
        const rows = db.prepare(`SELECT DISTINCT a.asset_id AS assetId
          FROM mood_board_release_assets a
          JOIN mood_board_releases r ON r.id = a.release_id
          WHERE r.project_id = ?`).all(projectId) as { assetId: string }[];
        for (const row of rows) yield row.assetId;
      },
    });
    api.routes.add({ id: 'moodboards.routes', groups: [
      { base: '/api', access: 'authenticated', routes: () => memberRoutes(services) },
      { base: '/api/public', access: 'public', routes: () => publicRoutes(services) },
    ] });
    api.backups.add({
      id: 'moodboards.archive', version: 1, fields: () => ({}),
      *collect({ project, projectId, docId }) {
        if (!docId && projectId) yield { path: 'mood-boards.json',
          data: new TextEncoder().encode(JSON.stringify({ version: 1, projectId, boards: collectMoodBoards(project) })) };
      },
    });
    api.duplicates.add({
      id: 'moodboards.duplicate', order: 15, allocate() {},
      copy(ctx) {
        try {
          const sources = moodSources(ctx.source, new Map(), true);
          duplicateMoodBoards(
            ctx.source,
            ctx.target,
            (id, replacement) => ctx.ids.allocate('moodboards', id, replacement),
            id => ctx.ids.allocate('production-media.asset', id, id),
            target => target.kind === 'scene' ? {
              ...target, docId: ctx.docIds.get(target.docId) ?? ctx.remapOrphanDocument(target.docId),
            } : sources.resolve(target) ? target : { ...target, id: ctx.remapOrphanDocument(target.id) },
          );
        } catch (error) { throw new HTTPException(422, { message: (error as Error).message }); }
      },
    });
  },
};
