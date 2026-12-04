import * as Y from 'yjs';
import { collectProductionGarbage, boundedInteger, plainObject, productionId, productionLimits } from '@inkwell/shared/kernel';
import { callSheetRestoreScope, callSheetSchema, collectCallSheets, isDaySource, parseCallSheetArchive, restoreCallSheetArchive,
  type CallSheet, type RowMap } from '@inkwell/shared/modules/call-sheets';
import { advanceDocumentGeneration, notifyDocumentReplacement, saveState } from '../../collab.js';
import type { ServerServices } from '../../core/modules/api.js';
import type { UserRow } from '../../db.js';
import { digest, insertRelease, invalid, releasePayload, type Release } from './release.js';

const releaseFields = ['id', 'sheetId', 'revision', 'createdAt', 'sourceHash', 'payloadHash', 'payloadVersion', 'payloadJson', 'copied', 'archived'] as const;
type ArchivedRelease = Pick<Release, typeof releaseFields[number]>;

export function callSheetArchive(services: ServerServices, project: Y.Doc, projectId: string) {
  const releases = services.db.prepare(`SELECT ${releaseFields.join(', ')} FROM call_sheet_releases
    WHERE projectId = ? ORDER BY sheetId, revision`).all(projectId) as ArchivedRelease[];
  return { ...collectCallSheets(project), projectId, releases };
}

function validateSnapshot(raw: unknown) {
  const fits = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
  if (!plainObject(raw) || Object.keys(raw).length !== 14 || !productionId(raw.id) || !productionId(raw.dayId) || !isDaySource(raw.source) || raw.source.dayId !== raw.dayId ||
    !callSheetSchema.csSheets.title(raw.title) || !callSheetSchema.csSheets.status(raw.status) ||
    !callSheetSchema.csSheets.weather(raw.weather) || !callSheetSchema.csSheets.weatherMode(raw.weatherMode) ||
    !callSheetSchema.csSheets.generalCall(raw.generalCall) ||
    !fits(raw.notices, productionLimits.hardStoredNote) || !fits(raw.privateNotes, productionLimits.hardStoredNote) ||
    !Array.isArray(raw.warnings) || raw.warnings.length > 20_000 || !raw.warnings.every(value => fits(value, 2000))) return false;
  const rows = (map: RowMap, rawRows: unknown) => {
    if (!Array.isArray(rawRows) || rawRows.length > (map === 'csRecipients' ? 500 : productionLimits.entities)) return false;
    const keys = Object.entries(callSheetSchema[map]).filter(([key]) => !['exists', 'sheetId', 'approval'].includes(key));
    const seen = new Set<string>();
    return rawRows.every(row => {
      if (!plainObject(row) || Object.keys(row).length !== keys.length + (map === 'csRecipients' ? 3 : 1) ||
        !productionId(row.id) || seen.has(row.id) || !keys.every(([key, check]) => check(row[key])) ||
        (row.placement as { parentId: string }).parentId !== raw.id) return false;
      seen.add(row.id);
      return map !== 'csRecipients' || (Array.isArray(row.characterIds) && row.characterIds.length <= productionLimits.entities &&
        row.characterIds.every(productionId) && fits(row.instructions, productionLimits.hardStoredNote));
    });
  };
  return rows('csRecipients', raw.recipients) && rows('csLocations', raw.locations) && rows('csPublicContacts', raw.publicContacts);
}

function archiveFor(projectId: string, raw: unknown) {
  const fail = () => invalid('Invalid Call Sheets archive. Export a new copy from this project.');
  if (!plainObject(raw) || raw.projectId !== projectId || Object.keys(raw).length !== 5 ||
    !Array.isArray(raw.releases) || raw.releases.length > 20_000) throw fail();
  let block: ReturnType<typeof parseCallSheetArchive>;
  try { block = parseCallSheetArchive({ version: raw.version, rows: raw.rows, texts: raw.texts }); }
  catch { throw fail(); }
  const ids = new Set<string>(), revisions = new Set<string>();
  const releases = raw.releases.map((item): Release => {
    if (!plainObject(item) || Object.keys(item).length !== releaseFields.length ||
      !productionId(item.id) || !productionId(item.sheetId) || !boundedInteger(item.revision, 1, Number.MAX_SAFE_INTEGER - 1) ||
      !boundedInteger(item.createdAt, 0, Number.MAX_SAFE_INTEGER) || (item.copied !== 0 && item.copied !== 1) ||
      (item.archived !== 0 && item.archived !== 1) || typeof item.sourceHash !== 'string' || item.sourceHash.length > 120 ||
      item.payloadVersion !== 1 || typeof item.payloadJson !== 'string' || typeof item.payloadHash !== 'string' ||
      digest(item.payloadJson) !== item.payloadHash) throw fail();
    const revision = JSON.stringify([item.sheetId, item.revision]);
    if (ids.has(item.id) || revisions.has(revision)) throw fail();
    ids.add(item.id); revisions.add(revision);
    let sheet: CallSheet;
    try { sheet = JSON.parse(item.payloadJson) as CallSheet; } catch { throw fail(); }
    if (!validateSnapshot(sheet) || sheet.id !== item.sheetId || sheet.source.sourceHash !== item.sourceHash) throw fail();
    return { ...(item as ArchivedRelease), projectId, dayId: sheet.dayId, createdBy: null };
  });
  return { block, releases };
}

export async function restoreArchive(services: ServerServices, projectId: string, user: UserRow, checkAccess: () => void, raw: unknown) {
  const { block, releases } = archiveFor(projectId, raw);
  const { db } = services, name = 'project:' + projectId;
  await services.withDoc(name, user, live => {
    checkAccess();
    const staged = new Y.Doc({ gcFilter: collectProductionGarbage });
    try {
      const vector = Y.encodeStateVector(live);
      Y.applyUpdate(staged, Y.encodeStateAsUpdate(live));
      restoreCallSheetArchive(staged, block);
      const diff = Y.encodeStateAsUpdate(staged, vector);
      const generation = db.transaction(() => {
        const find = db.prepare('SELECT * FROM call_sheet_releases WHERE projectId = ? AND sheetId = ? AND revision = ?');
        const revoke = db.prepare('UPDATE call_sheet_grants SET revokedAt = ? WHERE projectId = ? AND revokedAt IS NULL');
        revoke.run(Date.now(), projectId);
        const archivedIds = new Set(releases.map(row => row.id));
        for (const item of db.prepare('SELECT id FROM call_sheet_releases WHERE projectId = ?').all(projectId) as { id: string }[]) {
          if (!archivedIds.has(item.id)) db.prepare('UPDATE call_sheet_releases SET archived = 1 WHERE id = ?').run(item.id);
        }
        for (const item of releases) {
          const existing = find.get(projectId, item.sheetId, item.revision) as Release | undefined;
          if (existing) {
            releasePayload(existing);
            if (existing.id !== item.id || existing.payloadHash !== item.payloadHash) throw invalid('A release conflicts with immutable project history.');
          } else insertRelease(services, { ...item, copied: 1 }, null);
        }
        saveState(name, staged);
        return advanceDocumentGeneration(name, callSheetRestoreScope);
      }).immediate();
      Y.applyUpdate(live, diff);
      notifyDocumentReplacement(name, generation);
    } finally { staged.destroy(); }
  });
}
