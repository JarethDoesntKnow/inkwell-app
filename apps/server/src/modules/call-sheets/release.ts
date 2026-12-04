import { digest } from '../../kernel/http/releaseTokens.js';
import { HTTPException } from 'hono/http-exception';
import { productionId, ydocToScript } from '@inkwell/shared/kernel';
import { canonicalJson, daySource, draftPublicationBasis, field as sheetField, projectCallSheets, readCallSheetRegisters, sourceIsCurrent, timeError, timeFields, type CallSheet } from '@inkwell/shared/modules/call-sheets';
import { projectSchedule, readScheduleRegisters, field, type ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import { saveState } from '../../collab.js';
import type { ServerServices } from '../../core/modules/api.js';
import type { Doc } from 'yjs';

export { digest, newToken } from '../../kernel/http/releaseTokens.js';
export const gone = () => new HTTPException(404, { message: 'This call sheet link is unavailable.' });
export const invalid = (message: string) => new HTTPException(422, { message });

export type Release = {
  id: string; projectId: string; sheetId: string; dayId: string; revision: number; createdBy: string | null; createdAt: number;
  requestHash?: string | null; sourceHash: string; payloadHash: string; payloadVersion: 1; payloadJson: string; copied: number; archived: number;
};

export function sheetFor(project: Doc, id: string) {
  const projected = projectCallSheets(project);
  if (projected.blocked) throw invalid('Repair oversized Call Sheets data before continuing.');
  const sheet = projected.sheets.find(sheet => sheet.id === id);
  if (!sheet) throw gone();
  return sheet;
}

function dayReferences(project: Doc, dayId: string, regs = readScheduleRegisters(project).maps) {
  const days = regs.get('scDays')!, schedules = regs.get('scSchedules')!;
  const schedule = field<string>(days, dayId, 'scheduleId');
  if (!schedule || field(days, dayId, 'exists') !== true || field(schedules, schedule, 'exists') !== true) return null;
  return { schedule, links: regs.get('scScheduleScripts')! };
}

export const liveSheetsIndex = 'callsheets.public-drafts';

export function* liveSheetResources(project: Doc) {
  const sheets = readCallSheetRegisters(project);
  const schedule = readScheduleRegisters(project);
  if (sheets.blocked || schedule.blocked) return;
  for (const dayId of schedule.maps.get('scDays')!.keys()) {
    if (dayReferences(project, dayId, schedule.maps)) yield 'day:' + dayId;
  }
  const index = sheets.maps.get('csSheets')!;
  for (const id of index.keys()) {
    if (sheetField(index, id, 'exists') !== true || sheetField(index, id, 'status') === 'archived') continue;
    const dayId = sheetField<string>(index, id, 'dayId');
    const source = sheetField<CallSheet['source']>(index, id, 'source');
    if (dayId && source?.dayId === dayId && dayReferences(project, dayId, schedule.maps)) {
      yield 'sheet:' + id;
    }
  }
}

export function activeDay(project: Doc, sheet: CallSheet) {
  return sheet.status === 'draft' && !!dayReferences(project, sheet.dayId);
}

export function projectSourceDays({ db, readDoc }: ServerServices, projectId: string, project: Doc, dayId?: string) {
  const refs = dayId === undefined ? undefined : dayReferences(project, dayId);
  if (dayId !== undefined && !refs) throw gone();
  const links = refs?.links ?? readScheduleRegisters(project).maps.get('scScheduleScripts')!;
  const sources = new Map<string, ScheduleSource>();
  const find = db.prepare("SELECT name FROM documents WHERE id = ? AND project_id = ? AND kind = 'script' AND deleted = 0");
  for (const id of links.keys()) {
    if (field(links, id, 'exists') !== true || (refs && field(links, id, 'scheduleId') !== refs.schedule)) continue;
    const docId = field<string>(links, id, 'docId');
    if (!docId || sources.has(docId)) continue;
    const row = find.get(docId, projectId) as { name: string } | undefined;
    if (!row) { sources.set(docId, { name: 'Unavailable script', gone: true }); continue; }
    const doc = readDoc('doc:' + docId);
    try { sources.set(docId, { name: row.name, script: ydocToScript(doc) }); }
    finally { doc.destroy(); }
  }
  return projectSchedule(project, sources).days;
}

export function releaseSummary(release: Release) {
  const { id, sheetId, revision, createdAt, copied, archived } = release;
  return { id, sheetId, revision, createdAt, copied: !!copied, archived: !!archived };
}

export function getRelease({ db }: ServerServices, projectId: string, releaseId: string) {
  const row = db.prepare('SELECT * FROM call_sheet_releases WHERE projectId = ? AND id = ?').get(projectId, releaseId) as Release | undefined;
  if (!row) throw gone();
  return row;
}

export function releasePayload(release: Release): CallSheet {
  // Payloads are inserted only from validated projections or by project
  // duplication. A damaged record must fail closed before any share rendering.
  if (release.payloadVersion !== 1 || digest(release.payloadJson) !== release.payloadHash) throw gone();
  return JSON.parse(release.payloadJson) as CallSheet;
}

export function publish(services: ServerServices, projectId: string, sheetId: string, userId: string, body: Record<string, unknown>) {
  const { key, draftHash, dayHash, acknowledge } = body;
  if (!productionId(key) || typeof draftHash !== 'string' || !/^[0-9a-f]{64}$/.test(draftHash) ||
    typeof dayHash !== 'string' || !dayHash || dayHash.length > 120 || typeof acknowledge !== 'boolean') {
    throw new HTTPException(400, { message: 'Send a publication key, draft digest, source hash and warning acknowledgment.' });
  }
  const { db } = services;
  return db.transaction(() => {
    const replay = db.prepare('SELECT * FROM call_sheet_releases WHERE projectId = ? AND sheetId = ? AND requestKey = ?')
      .get(projectId, sheetId, key) as Release | undefined;
    if (replay) {
      if ((replay.requestHash ?? replay.payloadHash) !== draftHash) throw new HTTPException(409, { message: 'That publication key belongs to an earlier draft.' });
      return replay;
    }
    const project = services.readDoc('project:' + projectId);
    try {
      const sheet = sheetFor(project, sheetId);
      if (sheet.status !== 'draft') throw gone();
      const payload = canonicalJson(sheet), hash = digest(payload);
      const day = projectSourceDays(services, projectId, project, sheet.dayId).find(day => day.live && day.id === sheet.dayId);
      if (!day) throw gone();
      const source = daySource(day);
      if (draftHash !== digest(draftPublicationBasis(sheet)) || source.sourceHash !== dayHash) throw new HTTPException(409, { message: 'The draft or shoot day changed. Sync and review the latest version before publishing.' });
      if (!sheet.title.trim() || !sheet.source.date || !source.date) throw invalid('Publication requires a title and shoot date.');
      if (timeError(sheet.source, sheet.generalCall) || sheet.recipients.some(row => timeFields.some(key => timeError(sheet.source, row[key])))) {
        throw invalid('Correct the local times before publishing.');
      }
      if (sheet.recipients.length > 500) throw invalid('Resolve the oversized roster before publishing.');
      if ((sheet.warnings.length || !sourceIsCurrent(sheet.source, day, source)) && !acknowledge) {
        throw invalid('Review and acknowledge the remaining warnings.');
      }
      const next = db.prepare('SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM call_sheet_releases WHERE projectId = ? AND sheetId = ?')
        .get(projectId, sheetId) as { revision: number };
      const release: Release = {
        id: crypto.randomUUID(), projectId, sheetId, dayId: sheet.dayId, revision: next.revision, createdBy: userId, createdAt: Date.now(),
        requestHash: draftHash, sourceHash: sheet.source.sourceHash, payloadHash: hash, payloadVersion: 1, payloadJson: payload, copied: 0, archived: 0,
      };
      saveState('project:' + projectId, project);
      insertRelease(services, release, key);
      return release;
    } finally { project.destroy(); }
  })();
}

export function insertRelease({ db }: ServerServices, release: Release, key: string | null) {
  db.prepare(`INSERT INTO call_sheet_releases
    (id, projectId, sheetId, revision, createdBy, createdAt, sourceHash, payloadHash, payloadVersion, payloadJson, requestKey, copied, archived, dayId, requestHash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(release.id, release.projectId, release.sheetId, release.revision, release.createdBy,
    release.createdAt, release.sourceHash, release.payloadHash, release.payloadVersion, release.payloadJson, key, release.copied, release.archived, release.dayId, release.requestHash ?? null);
}
