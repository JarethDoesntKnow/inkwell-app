import type { Doc } from 'yjs';
import { compareBytewise, plainObject, plainProductionText, productionLimits, readOperation, tupleKey, type Operation } from '@inkwell/shared/kernel';
import { moodMaps, moodSchema, moodText, parseMoodText, readMoodRegisters, type MoodMap, type MoodPlacement, type MoodTarget } from './schema.js';

export type PortableMoodBoards = {
  version: 1;
  rows: [MoodMap, string, Operation][];
  texts: [string, string][];
};

export function parseMoodBoardsArchive(raw: unknown): PortableMoodBoards {
  const fail = () => { throw new Error('Invalid Mood Boards data. Export a new archive from the source project.'); };
  if (!plainObject(raw) || raw.version !== 1 || Object.keys(raw).length !== 3 ||
    !Array.isArray(raw.rows) || !Array.isArray(raw.texts)) return fail();
  const keys = new Set<string>(), counts = new Map<string, number>(), ids = new Map<string, Set<string>>();
  for (const row of raw.rows) {
    if (!Array.isArray(row) || row.length !== 3 || !moodMaps.includes(row[0]) || typeof row[1] !== 'string') return fail();
    const [map, key, value] = row;
    const op = readOperation(moodSchema, map, key, value);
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
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !parseMoodText(row[0]) ||
      typeof row[1] !== 'string' || row[1].length > productionLimits.hardStoredNote || names.has(row[0])) return fail();
    names.add(row[0]);
    if (names.size > 2 * productionLimits.entities) return fail();
  }
  return raw as PortableMoodBoards;
}

export function collectMoodBoards(project: Doc): PortableMoodBoards {
  const regs = readMoodRegisters(project);
  if (regs.invalid || regs.blocked) throw new Error('Repair invalid Mood Boards operations before exporting.');
  const rows: PortableMoodBoards['rows'] = [];
  for (const [map, index] of regs.maps) for (const [id, fields] of index) {
    for (const [field, versions] of fields) for (const { operationId, ...op } of versions) {
      rows.push([map as MoodMap, tupleKey([id, field, operationId]), structuredClone(op)]);
    }
  }
  const texts: PortableMoodBoards['texts'] = [];
  for (const root of project.share.keys()) {
    if (!parseMoodText(root)) continue;
    const text = plainProductionText(project, root);
    if (!text) throw new Error('Repair invalid Mood Boards text before exporting.');
    const value = text.toString();
    if (value) texts.push([root, value]);
  }
  return parseMoodBoardsArchive({ version: 1, rows, texts });
}

export function restoreMoodBoardsArchive(project: Doc, raw: unknown) {
  if (raw === undefined) return;
  const block = parseMoodBoardsArchive(raw);
  const maps = moodMaps.map(map => project.getMap(map));
  const existingTexts = [...project.share.keys()]
    .filter(parseMoodText)
    .map(root => plainProductionText(project, root))
    .filter((text): text is NonNullable<typeof text> => text !== null);
  const targetRoots = new Set(block.texts.map(([root]) => root));
  const targetTexts = [...targetRoots].map(root => project.getText(root));
  const clearSet = new Set([...existingTexts, ...targetTexts]);
  project.transact(() => {
    for (const map of maps) map.clear();
    for (const text of clearSet) if (text.length) text.delete(0, text.length);
    for (const [map, key, op] of block.rows) project.getMap(map).set(key, structuredClone(op));
    for (const [root, text] of block.texts) if (text) project.getText(root).insert(0, text);
  });
}

export function moodAssetIds(block: PortableMoodBoards) {
  const ids = new Set<string>();
  for (const [map, key, op] of block.rows) {
    if (map === 'mbCards' && JSON.parse(key)[1] === 'assetId' && typeof op.v === 'string') ids.add(op.v);
  }
  return ids;
}

export function remapMoodArchive(block: PortableMoodBoards, remap: {
  record(id: string): string;
  asset(id: string): string;
  target(target: MoodTarget): MoodTarget;
}): PortableMoodBoards {
  return {
    version: 1,
    rows: block.rows.map(([map, key, op]) => {
      const [id, field, operation] = JSON.parse(key) as string[];
      let v = op.v;
      if (field === 'boardId') v = remap.record(v as string);
      if (field === 'assetId' && typeof v === 'string') v = remap.asset(v);
      if (field === 'target') v = remap.target(v as MoodTarget);
      if (field === 'placement') {
        const { parentId, rank } = v as MoodPlacement;
        v = { parentId: parentId === null ? null : remap.record(parentId), rank };
      }
      return [map, tupleKey([remap.record(id), field, operation]), { ...op, v }];
    }),
    texts: block.texts.map(([root, value]) => {
      const { id, field } = parseMoodText(root)!;
      return [moodText(remap.record(id), field), value];
    }),
  };
}

/** Duplicate Mood Boards with order-preserving entity ID remapping so equal-rank ties and link winners stay identical. */
export function duplicateMoodBoards(
  source: Doc,
  target: Doc,
  allocate: (oldId: string, newId?: string) => string,
  remapAsset: (id: string) => string = id => id,
  remapTarget: (target: MoodTarget) => MoodTarget = value => value,
) {
  const block = collectMoodBoards(source);
  const ids = new Set<string>();
  for (const [root] of block.texts) {
    const parsed = parseMoodText(root);
    if (parsed) ids.add(parsed.id);
  }
  for (const [, key, op] of block.rows) {
    const [id, field] = JSON.parse(key) as string[];
    ids.add(id);
    if (field === 'boardId') ids.add(op.v as string);
    if (field === 'placement' && (op.v as MoodPlacement).parentId !== null) {
      ids.add((op.v as MoodPlacement).parentId!);
    }
  }
  const sortedIds = [...ids].sort(compareBytewise);
  const newIds = sortedIds.map(() => String(crypto.randomUUID())).sort(compareBytewise);
  sortedIds.forEach((id, index) => allocate(id, newIds[index]));
  restoreMoodBoardsArchive(target, remapMoodArchive(block, {
    record: id => allocate(id),
    asset: remapAsset,
    target: remapTarget,
  }));
}
