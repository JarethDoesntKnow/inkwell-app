import type { Doc } from 'yjs';
import { projectSchedule, type ShootDay } from '@inkwell/shared/modules/shooting-schedule';
import { daySource, sourceFingerprint, sourceIsCurrent } from './projection.js';
import { compareBytewise, plainObject, plainProductionText, productionLimits, readOperation, tupleKey, type Operation } from '@inkwell/shared/kernel';
import { callSheetMaps, callSheetSchema, parseSheetText, readCallSheetRegisters, sheetText, type CallSheetMap, type DaySource, type Placement } from './schema.js';

export type PortableCallSheets = {
  version: 1;
  rows: [CallSheetMap, string, Operation][];
  texts: [string, string][];
};

export function parseCallSheetArchive(raw: unknown): PortableCallSheets {
  const fail = () => { throw new Error('Invalid Call Sheets data. Export a new archive from the source project.'); };
  if (!plainObject(raw) || raw.version !== 1 || Object.keys(raw).length !== 3 ||
    !Array.isArray(raw.rows) || !Array.isArray(raw.texts)) return fail();
  const keys = new Set<string>(), counts = new Map<string, number>(), ids = new Map<string, Set<string>>();
  for (const row of raw.rows) {
    if (!Array.isArray(row) || row.length !== 3 || !callSheetMaps.includes(row[0]) || typeof row[1] !== 'string') return fail();
    const [map, key, value] = row;
    const op = readOperation(callSheetSchema, map, key, value);
    const address = tupleKey([map, key]);
    if (!op || keys.has(address)) return fail();
    keys.add(address);
    const count = (counts.get(map) ?? 0) + 1;
    counts.set(map, count);
    let entities = ids.get(map);
    if (!entities) ids.set(map, entities = new Set());
    entities.add(op.id);
    if (count > productionLimits.operationsPerMap || entities.size > productionLimits.entities) return fail();
  }
  const names = new Set<string>();
  for (const row of raw.texts) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !parseSheetText(row[0]) ||
      typeof row[1] !== 'string' || row[1].length > productionLimits.hardStoredNote || names.has(row[0])) return fail();
    names.add(row[0]);
    if (names.size > productionLimits.entities * 3) return fail();
  }
  return raw as PortableCallSheets;
}

export function collectCallSheets(project: Doc): PortableCallSheets {
  const regs = readCallSheetRegisters(project);
  if (regs.invalid || regs.blocked) throw new Error('Repair invalid Call Sheets operations before exporting.');
  const rows: PortableCallSheets['rows'] = [];
  for (const [map, index] of regs.maps) for (const [id, fields] of index) {
    for (const [field, versions] of fields) for (const { operationId, ...op } of versions) {
      rows.push([map as CallSheetMap, tupleKey([id, field, operationId]), structuredClone(op)]);
    }
  }
  const texts: PortableCallSheets['texts'] = [];
  for (const root of project.share.keys()) {
    if (!parseSheetText(root)) continue;
    const text = plainProductionText(project, root);
    if (!text) throw new Error('Repair invalid Call Sheets text before exporting.');
    texts.push([root, text.toString()]);
  }
  return { version: 1, rows, texts };
}

export function restoreCallSheetArchive(project: Doc, raw: unknown) {
  if (raw === undefined) return;
  const block = parseCallSheetArchive(raw);
  const maps = callSheetMaps.map(map => project.getMap(map));
  const texts = [...new Set([...project.share.keys()].filter(parseSheetText).concat(block.texts.map(([root]) => root)))]
    .map(root => project.getText(root));
  project.transact(() => {
    for (const map of maps) map.clear();
    for (const text of texts) text.delete(0, text.length);
    for (const [map, key, op] of block.rows) project.getMap(map).set(key, structuredClone(op));
    for (const [root, text] of block.texts) if (text) project.getText(root).insert(0, text);
  });
}

export function duplicateCallSheets(source: Doc, target: Doc, docs: ReadonlyMap<string, string>, scheduleId: (id: string) => string,
  sourceDays = projectSchedule(source).days, remapOrphan?: (id: string) => string, contactId?: (id: string) => string) {
  const block = collectCallSheets(source);
  const ids = new Map<string, string>(), orphanDocs = new Map<string, string>();
  const allocate = (map: Map<string, string>, key: string) => {
    if (!map.has(key)) map.set(key, crypto.randomUUID());
    return map.get(key)!;
  };
  const remap = (id: string) => allocate(ids, id);
  // Preserve the ID tie-break for equal ranks. Operation IDs retain their
  // original order, so remapping entity IDs cannot change register winners.
  const oldIds = new Set(block.rows.map(([, key]) => (JSON.parse(key) as string[])[0]));
  const newIds = [...oldIds].map(() => crypto.randomUUID()).sort(compareBytewise);
  [...oldIds].sort(compareBytewise).forEach((id, i) => ids.set(id, newIds[i]));
  const docId = (id: string) => docs.get(id) ?? remapOrphan?.(id) ?? allocate(orphanDocs, id);
  const days = new Map(sourceDays.map(day => [day.id, day]));
  const remapSource = ({ sourceHash, ...snapshot }: DaySource): DaySource => {
    const mapped = { ...snapshot, dayId: scheduleId(snapshot.dayId), scenes: snapshot.scenes.map(scene => ({
      ...scene, stripId: scheduleId(scene.stripId), docId: docId(scene.docId),
    })) };
    // v2 and v3 share the facts digest. A legacy snapshot has only one hash,
    // so recover those facts only if the original source still matches.
    const day = days.get(snapshot.dayId);
    const live = day && !sourceHash.includes(':') ? daySource(day) : undefined;
    const facts = sourceHash.startsWith('v2:') || sourceHash.startsWith('v3:') ? sourceHash.split(':')[2] :
      live && day && sourceIsCurrent({ ...snapshot, sourceHash }, day, live) ? live.sourceHash.split(':')[2] : 'legacy-' + sourceHash;
    return { ...mapped, sourceHash: sourceFingerprint(mapped, /^[a-z0-9-]{1,90}$/.test(facts) ? facts : 'legacy-unknown') };
  };
  restoreCallSheetArchive(target, {
    version: 1,
    rows: block.rows.map(([map, key, op]) => {
      const [id, field, opId] = JSON.parse(key) as [string, string, string];
      let v = op.v;
      if (field === 'dayId') v = scheduleId(v as string);
      if (field === 'sheetId' || field === 'recipientId') v = remap(v as string);
      if (field === 'placement') v = { ...(v as Placement), parentId: remap((v as Placement).parentId) };
      if (field === 'contactId' && typeof v === 'string' && contactId) v = contactId(v);
      if (field === 'source') v = remapSource(v as DaySource);
      return [map, tupleKey([remap(id), field, opId]), { ...op, v }];
    }),
    texts: block.texts.map(([root, text]) => {
      const { id, field } = parseSheetText(root)!;
      return [sheetText(remap(id), field), text];
    }),
  });
  return { remap, docId, remapSource };
}
