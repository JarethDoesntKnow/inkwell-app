import { productionLimits } from '../../production/registers.js';
import type { Doc } from 'yjs';
import type { PortableContext } from '../../extensions/index.js';
import {
  compare, isId, isUuid, jitteredPositionBetween, key, limits, parseKey, parseProductionText, parseProvenanceKey,
  positionBetween, productionText, readRegisters, readText, textRoot, validField, writeFields, type FieldWrite, type Scalar,
} from '@inkwell/shared/modules/shot-list';
import { storyboardMaps, type StoryboardMap } from './storyboard.js';

type RecordData = {
  map: StoryboardMap;
  id: string;
  fields: [string, Scalar][];
  caption?: string;
  alt?: string;
};
type FrameProvenance = [sourceDocId: string, namespace: StoryboardMap, origId: string, targetId: string];
export type PortableStoryboard = {
  version: 1;
  sourceDocId?: string;
  records: RecordData[];
  provenance?: FrameProvenance[];
};
const caps: Record<StoryboardMap, number> = {
  storyboardFields: 1,
  frameFields: limits.frames,
};

export function collectStoryboard({ project, docId }: PortableContext, replace: boolean): PortableStoryboard | null {
  const { data, invalid } = readRegisters(project, docId, storyboardMaps);
  if (invalid) throw new Error('Repair invalid storyboard data before exporting.');
  const records: RecordData[] = [];
  const knownFrames = new Set<string>();
  for (const map of storyboardMaps) {
    const rows = data.get(map)!;
    if (rows.size > caps[map]) throw new Error('This script exceeds the portable storyboard data limit.');
    for (const [id, fields] of rows) {
      if (map === 'frameFields') knownFrames.add(id);
      const row: RecordData = { map, id, fields: [...fields] };
      if (map === 'frameFields') {
        const caption = readText(project, 'frameCaption', docId, id);
        const alt = readText(project, 'frameAlt', docId, id);
        if (caption.invalid || alt.invalid) throw new Error('Repair invalid storyboard text before exporting.');
        row.caption = caption.value;
        row.alt = alt.value;
      }
      records.push(row);
    }
  }
  // Include text-only incomplete recovery frames that have frameCaption/frameAlt without frameFields registers.
  let frameCount = knownFrames.size;
  for (const rootName of project.share.keys()) {
    const parsed = parseProductionText(rootName);
    if (!parsed || parsed.docId !== docId) continue;
    if (parsed.kind !== 'frameCaption' && parsed.kind !== 'frameAlt') continue;
    if (knownFrames.has(parsed.id)) continue;
    knownFrames.add(parsed.id);
    const caption = readText(project, 'frameCaption', docId, parsed.id);
    const alt = readText(project, 'frameAlt', docId, parsed.id);
    if (caption.invalid || alt.invalid) throw new Error('Repair invalid storyboard text before exporting.');
    if (caption.value.length === 0 && alt.value.length === 0) continue;
    if (++frameCount > caps.frameFields) throw new Error('This script exceeds the portable storyboard data limit.');
    records.push({ map: 'frameFields', id: parsed.id, fields: [], caption: caption.value, alt: alt.value });
  }
  const provenance: FrameProvenance[] = [];
  const importedFrames = project.getMap<string>('importedFrameIds');
  for (const [entry, targetId] of importedFrames) {
    const parts = parseProvenanceKey(entry);
    if (!parts || parts[0] !== docId || !isUuid(targetId)) continue;
    const [, origSourceDoc, namespace, origId] = parts;
    if (!storyboardMaps.includes(namespace as StoryboardMap)) continue;
    provenance.push([origSourceDoc, namespace as StoryboardMap, origId, targetId]);
  }
  if (!records.length && !provenance.length && !replace) return null;
  return {
    version: 1,
    sourceDocId: docId,
    records,
    ...(provenance.length ? { provenance } : {}),
  };
}

export function parseStoryboard(raw: unknown): PortableStoryboard {
  const value = raw as PortableStoryboard | null;
  const fail = (): never => { throw new Error('Invalid or oversized portable storyboard.'); };
  if (!value || value.version !== 1 || (value.sourceDocId !== undefined && !isId(value.sourceDocId)) ||
      !Array.isArray(value.records) || value.records.length > limits.frames + 1) return fail();
  const seen = new Set<string>();
  const counts = new Map<StoryboardMap, number>();
  for (const row of value.records) {
    if (!row || !storyboardMaps.includes(row.map) || !isId(row.id) || !Array.isArray(row.fields) || row.fields.length > 20) return fail();
    if (row.caption !== undefined && (row.map !== 'frameFields' || typeof row.caption !== 'string' || row.caption.length > productionLimits.hardStoredNote)) return fail();
    if (row.alt !== undefined && (row.map !== 'frameFields' || typeof row.alt !== 'string' || row.alt.length > productionLimits.hardStoredNote)) return fail();
    const id = key([row.map, row.id]);
    if (seen.has(id)) return fail();
    seen.add(id);
    counts.set(row.map, (counts.get(row.map) ?? 0) + 1);
    if (counts.get(row.map)! > caps[row.map]) return fail();
    const fields = new Set<string>();
    for (const field of row.fields) {
      if (!Array.isArray(field) || field.length !== 2 || !isId(field[0]) || fields.has(field[0]) ||
          !validField(row.map, field[0], field[1])) return fail();
      fields.add(field[0]);
    }
  }
  if (value.provenance !== undefined) {
    if (!Array.isArray(value.provenance) || value.provenance.length > limits.frames + 1) return fail();
    for (const entry of value.provenance) {
      if (!Array.isArray(entry) || entry.length !== 4 ||
          typeof entry[0] !== 'string' || entry[0].length > 120 ||
          !storyboardMaps.includes(entry[1]) || !isId(entry[2]) || !isUuid(entry[3])) return fail();
    }
  }
  return value;
}

export function validateStoryboardDependencies(value: PortableStoryboard, present: ReadonlySet<string>): void {
  const hasFrames = value.records.some(row => row.map === 'frameFields');
  if (hasFrames && !present.has('shot-list.entries')) {
    throw new Error('Storyboard frames require shot list data in the same export. Export a full JSON, FDX, or production package.');
  }
}

export function removeStoryboardScope(project: Doc, docId: string) {
  for (const map of storyboardMaps) {
    const root = project.getMap(map);
    for (const entry of root.keys()) if (parseKey(entry, 4)?.[0] === docId) root.delete(entry);
  }
  const importedFrames = project.getMap('importedFrameIds');
  for (const entry of importedFrames.keys()) if (parseProvenanceKey(entry)?.[0] === docId) importedFrames.delete(entry);
  for (const name of project.share.keys()) {
    const colon = name.indexOf(':');
    const kind = name.slice(0, colon);
    if (kind !== 'frameCaption' && kind !== 'frameAlt') continue;
    const parts = parseKey(name.slice(colon + 1), 2);
    if (!parts || parts[0] !== docId) continue;
    const text = productionText(project, kind, docId, parts[1]);
    if (text?.length) text.delete(0, text.length);
  }
}

export function remapImportedFrameIds(
  source: Doc,
  target: Doc,
  oldDocId: string,
  newDocId: string,
  idMap: ReadonlyMap<string, string>,
) {
  const srcImported = source.getMap<string>('importedFrameIds');
  const dstImported = target.getMap<string>('importedFrameIds');
  for (const [entry, oldTargetId] of srcImported) {
    const parts = parseProvenanceKey(entry);
    if (!parts || parts[0] !== oldDocId || typeof oldTargetId !== 'string') continue;
    const [, origSourceDoc, namespace, origId] = parts;
    const newTargetId = idMap.get(key([namespace, oldTargetId]));
    if (newTargetId) {
      dstImported.set(key([newDocId, origSourceDoc, namespace, origId]), newTargetId);
    }
  }
}

export function restoreStoryboard(
  ctx: PortableContext,
  value: PortableStoryboard,
  mode: 'merge' | 'replace',
  options: { asset?: (id: string) => string; origin?: unknown; outIds?: Map<string, string> } = {},
) {
  const { project, docId } = ctx;
  const hasFrames = value.records.some(row => row.map === 'frameFields');
  if (hasFrames && ctx.presentCodecs && !ctx.presentCodecs.has('shot-list.entries')) {
    throw new Error('Storyboard frames require shot list data in the same export. Export a full JSON, FDX, or production package.');
  }

  const ids = options.outIds ?? new Map<string, string>();
  const inPlace = !!ctx.inPlace;
  const existing = inPlace ? readRegisters(project, docId, ['shotFields', ...storyboardMaps]).data : undefined;
  const existingFrames = existing?.get('frameFields');
  const hasFrameText = (id: string) => (['frameCaption', 'frameAlt'] as const).some(kind => {
    if (!project.share.has(textRoot(kind, docId, id))) return false;
    const { value, invalid } = readText(project, kind, docId, id);
    return invalid || value.length > 0;
  });
  const sameDocument = inPlace && (value.sourceDocId === docId || (!value.sourceDocId &&
    value.records.some(row => row.map === 'frameFields' && (existingFrames?.has(row.id) || hasFrameText(row.id)))));
  const imported = project.getMap<string>('importedFrameIds');
  const recorded = new Map<string, string>();

  const remap = (namespace: string, id: string): string => {
    if (namespace === 'storyboardFields') return docId;
    const k = key([namespace, id]);
    if (!ids.has(k)) {
      const fromShared = namespace === 'shotFields' ? ctx.remapped?.get(k) : undefined;
      const provenance = key([docId, value.sourceDocId ?? '', namespace, id]);
      const previous = imported.get(provenance);
      const isFrame = namespace === 'frameFields';
      const next = fromShared ?? (sameDocument && (isFrame || namespace === 'shotFields') ? id
        : isFrame && isUuid(previous) ? previous
        : crypto.randomUUID());
      ids.set(k, next);
      if (isFrame && (mode === 'replace' || previous !== next)) recorded.set(provenance, next);
    }
    return ids.get(k)!;
  };

  // Prevent fractional position collisions per shot while preserving live frame order.
  const occupiedPositions = new Map<string, Set<string>>();
  const livePositions = new Map<string, string[]>();
  if (mode === 'merge') {
    const existingFrames = (existing ?? readRegisters(project, docId, storyboardMaps).data).get('frameFields');
    if (existingFrames) {
      for (const fields of existingFrames.values()) {
        const shotId = fields.get('shotId');
        const pos = fields.get('position');
        if (typeof shotId !== 'string' || typeof pos !== 'string') continue;
        let used = occupiedPositions.get(shotId);
        if (!used) occupiedPositions.set(shotId, used = new Set());
        used.add(pos);
        if (fields.get('exists') === true && fields.get('deleted') !== true) {
          let list = livePositions.get(shotId);
          if (!list) livePositions.set(shotId, list = []);
          list.push(pos);
        }
      }
      for (const list of livePositions.values()) list.sort(compare);
    }
  }

  // Order records so live frames are allocated first in (position, id) order,
  // before deleted/incomplete frames, so deleted frames never displace live order.
  const fieldMaps = new Map<RecordData, Map<string, Scalar>>();
  for (const row of value.records) fieldMaps.set(row, new Map(row.fields));
  const isLiveFrame = (row: RecordData) => {
    if (row.map !== 'frameFields') return false;
    const fields = fieldMaps.get(row)!;
    return fields.get('exists') === true && fields.get('deleted') !== true;
  };
  const boardRows = value.records.filter(row => row.map === 'storyboardFields');
  const liveFrameRows = value.records.filter(isLiveFrame).sort((a, b) => {
    const posA = String(fieldMaps.get(a)!.get('position') ?? '');
    const posB = String(fieldMaps.get(b)!.get('position') ?? '');
    return compare(posA, posB) || compare(a.id, b.id);
  });
  const otherFrameRows = value.records.filter(row => row.map === 'frameFields' && !isLiveFrame(row));
  const orderedRows = [...boardRows, ...liveFrameRows, ...otherFrameRows];

  const incomingLivePositions = new Map<string, string[]>();
  const lastLiveAssigned = new Map<string, string>();
  for (const row of liveFrameRows) {
    const fields = fieldMaps.get(row)!;
    const rawShotId = fields.get('shotId');
    const pos = fields.get('position');
    if (typeof rawShotId !== 'string' || typeof pos !== 'string') continue;
    const mappedShotId = remap('shotFields', rawShotId);
    let list = incomingLivePositions.get(mappedShotId);
    if (!list) incomingLivePositions.set(mappedShotId, list = []);
    list.push(pos);
  }

  const allocFramePosition = (shotId: string, originalPos: string, isLive: boolean): string => {
    let used = occupiedPositions.get(shotId);
    if (!used) occupiedPositions.set(shotId, used = new Set());
    let list = livePositions.get(shotId);
    if (!list) livePositions.set(shotId, list = []);
    const record = (pos: string) => {
      used!.add(pos);
      if (isLive) {
        list!.push(pos);
        list!.sort(compare);
        lastLiveAssigned.set(shotId, pos);
      }
      return pos;
    };
    const appendAfterMax = () => {
      let max: string | null = null;
      for (const p of used!) if (!max || compare(p, max) > 0) max = p;
      return record(positionBetween(max, null));
    };
    if (isLive) {
      const prevLive = lastLiveAssigned.get(shotId) ?? null;
      if (!used.has(originalPos) && (prevLive === null || compare(originalPos, prevLive) > 0)) {
        return record(originalPos);
      }
      const lo = prevLive !== null && compare(prevLive, originalPos) >= 0 ? prevLive : originalPos;
      const incoming = incomingLivePositions.get(shotId) ?? [];
      const nextIncoming = incoming.find(pos => compare(pos, lo) > 0) ?? null;
      const nextExisting = list.find(pos => compare(pos, lo) > 0) ?? null;
      const hi = nextIncoming && nextExisting
        ? (compare(nextIncoming, nextExisting) <= 0 ? nextIncoming : nextExisting)
        : (nextIncoming ?? nextExisting);
      try {
        return record(jitteredPositionBetween(lo, hi, used));
      } catch {
        return appendAfterMax();
      }
    }
    if (!used.has(originalPos)) return record(originalPos);
    return appendAfterMax();
  };

  const writes: FieldWrite[] = [];
  const texts: [NonNullable<ReturnType<typeof productionText>>, string][] = [];
  const existingBoard = existing?.get('storyboardFields')?.get(docId);

  for (const row of orderedRows) {
    if (row.map === 'storyboardFields') {
      if (mode === 'merge' && existingBoard) continue;
      for (const [field, scalar] of row.fields) {
        writes.push(['storyboardFields', docId, field, scalar]);
      }
      continue;
    }
    const id = remap('frameFields', row.id);
    if (mode === 'merge') {
      if (existingFrames?.has(id) || hasFrameText(id)) continue;
      if (imported.get(key([docId, value.sourceDocId ?? '', row.map, row.id])) === id) continue;
    }
    const fieldMap = fieldMaps.get(row)!;
    const rawShotId = fieldMap.get('shotId');
    const mappedShotId = typeof rawShotId === 'string' ? remap('shotFields', rawShotId) : '';
    const liveRow = isLiveFrame(row);
    for (const [field, scalar] of row.fields) {
      let next = scalar;
      if (typeof scalar === 'string') {
        if (field === 'shotId') next = mappedShotId;
        if (field === 'assetId' && options.asset) next = options.asset(scalar);
        if (field === 'position' && mode === 'merge' && mappedShotId) {
          next = allocFramePosition(mappedShotId, scalar, liveRow);
        }
      }
      writes.push(['frameFields', id, field, next]);
    }
    if (row.caption) {
      const text = productionText(project, 'frameCaption', docId, id);
      if (!text) throw new Error('Invalid frame caption text in destination.');
      texts.push([text, row.caption]);
    }
    if (row.alt) {
      const text = productionText(project, 'frameAlt', docId, id);
      if (!text) throw new Error('Invalid frame description text in destination.');
      texts.push([text, row.alt]);
    }
  }

  const restoredProvenance = new Map<string, string>();
  if (value.provenance?.length) {
    for (const [origSourceDoc, namespace, origId, oldTargetId] of value.provenance) {
      const mappedTarget = ids.get(key([namespace, oldTargetId])) ?? (sameDocument ? oldTargetId : undefined);
      if (!mappedTarget || !isUuid(mappedTarget)) continue;
      const provKey = key([docId, origSourceDoc, namespace, origId]);
      if (mode === 'replace' || (!imported.has(provKey) && !recorded.has(provKey))) {
        restoredProvenance.set(provKey, mappedTarget);
      }
    }
  }

  if (mode === 'merge' && writes.length === 0 && texts.length === 0 && recorded.size === 0 && restoredProvenance.size === 0) {
    return;
  }

  writeFields(project, docId, writes, options.origin, () => {
    for (const [k, id] of restoredProvenance) imported.set(k, id);
    for (const [k, id] of recorded) imported.set(k, id);
    for (const [text, content] of texts) text.insert(0, content);
  }, mode === 'replace' ? () => removeStoryboardScope(project, docId) : undefined);
}
