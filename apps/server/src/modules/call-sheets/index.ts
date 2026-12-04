import { HTTPException } from 'hono/http-exception';
import { productionLimits } from '@inkwell/shared/kernel';
import { canonicalJson, duplicateCallSheets } from '@inkwell/shared/modules/call-sheets';
import { privateShareHeaders } from '../../core/modules/api.js';
import type { ServerModule } from '../../core/modules/api.js';
import { callSheetArchive } from './archive.js';
import { callSheetGuard, isSheetText } from './guard.js';
import { digest, insertRelease, liveSheetResources, liveSheetsIndex, projectSourceDays, releasePayload, type Release } from './release.js';
import { memberRoutes, publicRoutes } from './routes.js';

export const module: ServerModule = {
  id: 'callsheets', requires: ['schedule'],
  register(api) {
    const { services } = api;
    api.modules.add({ id: 'callsheets', label: 'Call Sheets' });
    api.migrations.add({
      id: 'callsheets.releases', version: 1,
      up(db) {
        db.exec(`CREATE TABLE IF NOT EXISTS call_sheet_releases (
          id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          sheetId TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
          createdBy TEXT REFERENCES users(id) ON DELETE SET NULL, createdAt INTEGER NOT NULL,
          sourceHash TEXT NOT NULL, payloadHash TEXT NOT NULL, payloadVersion INTEGER NOT NULL,
          payloadJson TEXT NOT NULL, requestKey TEXT, copied INTEGER NOT NULL, archived INTEGER NOT NULL,
          UNIQUE(projectId, sheetId, revision), UNIQUE(projectId, sheetId, requestKey)
        );
        CREATE TABLE IF NOT EXISTS call_sheet_grants (
          id TEXT PRIMARY KEY, tokenHash TEXT NOT NULL UNIQUE, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          releaseId TEXT NOT NULL REFERENCES call_sheet_releases(id) ON DELETE CASCADE,
          recipientId TEXT, kind TEXT NOT NULL, expiresAt INTEGER, revokedAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS call_sheet_release_grants ON call_sheet_grants(projectId, releaseId);`);
      },
    });
    api.migrations.add({
      id: 'callsheets.release-days', version: 2,
      up(db) {
        const columns = db.pragma('table_info(call_sheet_releases)') as { name: string }[];
        if (!columns.some(column => column.name === 'dayId')) db.exec('ALTER TABLE call_sheet_releases ADD COLUMN dayId TEXT');
        db.exec(`UPDATE call_sheet_releases SET dayId = json_extract(payloadJson, '$.dayId')
          WHERE dayId IS NULL AND json_valid(payloadJson)`);
      },
    });
    api.migrations.add({ id: 'callsheets.release-request-hash', version: 3, up(db) {
      const columns = db.pragma('table_info(call_sheet_releases)') as { name: string }[];
      if (!columns.some(column => column.name === 'requestHash')) db.exec('ALTER TABLE call_sheet_releases ADD COLUMN requestHash TEXT');
    } });
    api.validators.add({ id: 'callsheets.guard', kind: 'project', beforeUpdate: callSheetGuard(services),
      isTextRoot: isSheetText, maxTextLength: productionLimits.hardStoredNote });
    api.projectResources.add({ id: liveSheetsIndex, collect: liveSheetResources });
    api.publicPages.add({ id: 'callsheets.public', path: '/call-sheet/:token', headers: privateShareHeaders });
    api.routes.add({ id: 'callsheets.routes', groups: [
      { base: '/api', access: 'authenticated', routes: () => memberRoutes(services) },
      { base: '/api/public', access: 'public', routes: () => publicRoutes(services) },
    ] });
    api.backups.add({
      id: 'callsheets.archive', version: 1, fields: () => ({}),
      *collect({ project, projectId, docId }) {
        if (docId || !projectId) return;
        yield { path: 'call-sheets.json', data: new TextEncoder().encode(JSON.stringify(callSheetArchive(services, project, projectId))) };
      },
    });
    api.duplicates.add({
      id: 'callsheets.duplicate', order: 10, allocate() {},
      copy(ctx) {
        const scheduleId = (id: string) => ctx.ids.allocate('schedule', id);
        try {
          const sourceDays = ctx.projects ? projectSourceDays(services, ctx.projects.source, ctx.source) : undefined;
          const contactId = (id: string) => ctx.ids.allocate('contacts', id);
          const { remap, remapSource } = duplicateCallSheets(
            ctx.source, ctx.target, ctx.docIds, scheduleId, sourceDays, ctx.remapOrphanDocument, contactId,
          );
          if (!ctx.projects) return;
          const { source, target } = ctx.projects;
          const releases = services.db.prepare('SELECT * FROM call_sheet_releases WHERE projectId = ?').all(source) as Release[];
          services.db.transaction(() => {
            for (const release of releases) {
              const sheet = releasePayload(release);
              sheet.id = remap(sheet.id);
              sheet.dayId = scheduleId(sheet.dayId);
              sheet.source = remapSource(sheet.source);
              for (const row of [...sheet.recipients, ...sheet.locations, ...sheet.publicContacts]) {
                row.id = remap(row.id);
                if ('contactId' in row && row.contactId) row.contactId = contactId(row.contactId);
                row.placement.parentId = sheet.id;
              }
              const payloadJson = canonicalJson(sheet);
              insertRelease(services, { ...release, id: crypto.randomUUID(), projectId: target, sheetId: sheet.id, dayId: sheet.dayId,
                copied: 1, createdBy: null, sourceHash: sheet.source.sourceHash, payloadJson, payloadHash: digest(payloadJson) }, null);
            }
          })();
          ctx.rollback?.(() => services.db.prepare('DELETE FROM call_sheet_releases WHERE projectId = ?').run(target));
        } catch (error) {
          throw new HTTPException(422, { message: error instanceof Error ? error.message : 'Could not duplicate Call Sheets.' });
        }
      },
    });
  },
};
