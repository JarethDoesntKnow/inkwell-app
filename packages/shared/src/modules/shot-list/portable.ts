import { productionLimits } from '../../production/registers.js';
import { sourceLineMapping } from '@inkwell/shared/kernel';
import type { Doc } from 'yjs';
import type { PortableContext } from '../../extensions/index.js';
import {
  compare, isId, isUuid, jitteredPositionBetween, key, limits, parseKey, parseProductionText, parseProvenanceKey,
  positionBetween, productionText, readRegisters, readText, shotMaps, textRoot, validField, writeFields,
  type FieldWrite, type Scalar,
} from './registers.js';
import { shotSources } from './lineRefs.js';

type MapName = typeof shotMaps[number];
type RecordData = { map: MapName; id: string; fields: [string, Scalar][]; text?: string };
type Hint = [id: string, scene: number, order: number, type: string, hash: string];
type ShotProvenance = [sourceDocId: string, namespace: MapName, origId: string, targetId: string];
type LineProvenance = [origLineId: string, targetLineId: string];
export type PortableShots = {
  version: 1;
  sourceDocId?: string;
  records: RecordData[];
  hints: Hint[];
  provenance?: ShotProvenance[];
  lineProvenance?: LineProvenance[];
};
const caps = { shotFields: limits.shots, shotRefFields: limits.refs, shotImageFields: limits.shots * limits.images, productionReviews: limits.refs };

export function shotScopeIds(project: Doc, docId: string): Set<string> {
  const { data } = readRegisters(project, docId);
  const ids = new Set(data.get('shotFields')!.keys());
  for (const map of ['shotRefFields', 'shotImageFields', 'productionReviews'] as const) {
    for (const fields of data.get(map)!.values()) {
      const owner = fields.get('shotId');
      if (typeof owner === 'string') ids.add(owner);
    }
  }
  for (const rootName of project.share.keys()) {
    const parsed = parseProductionText(rootName);
    if (!parsed || parsed.docId !== docId || parsed.kind !== 'shotNotes') continue;
    if (ids.has(parsed.id)) continue;
    const notes = readText(project, 'shotNotes', docId, parsed.id);
    if (notes.value.length > 0 || notes.invalid) ids.add(parsed.id);
  }
  return ids;
}

export function collectShots({ project, docId, script }: PortableContext, replace: boolean): PortableShots | null {
  const { data, invalid } = readRegisters(project, docId);
  if (invalid) throw new Error('Repair invalid shot data before exporting.');
  const records: RecordData[] = [];
  const knownShots = new Set<string>();
  const knownImages = new Set<string>();
  for (const map of shotMaps) {
    const rows = data.get(map)!;
    if (rows.size > caps[map]) throw new Error('This script exceeds the portable shot data limit.');
    for (const [id, fields] of rows) {
      if (map === 'shotFields') knownShots.add(id);
      if (map === 'shotImageFields') knownImages.add(id);
      const row: RecordData = { map, id, fields: [...fields] };
      if (map === 'shotFields' || map === 'shotImageFields') {
        const notes = readText(project, map === 'shotFields' ? 'shotNotes' : 'shotImageAlt', docId, id);
        if (notes.invalid) throw new Error('Repair invalid shot text before exporting.');
        row.text = notes.value;
      }
      records.push(row);
    }
  }
  // A peer's text can survive undo of its shot or attachment.
  for (const rootName of project.share.keys()) {
    const parsed = parseProductionText(rootName);
    if (!parsed || parsed.docId !== docId || (parsed.kind !== 'shotNotes' && parsed.kind !== 'shotImageAlt')) continue;
    const map = parsed.kind === 'shotNotes' ? 'shotFields' : 'shotImageFields';
    const known = map === 'shotFields' ? knownShots : knownImages;
    if (known.has(parsed.id)) continue;
    const text = readText(project, parsed.kind, docId, parsed.id);
    if (text.invalid) throw new Error('Repair invalid production text before exporting.');
    if (!text.value) continue;
    known.add(parsed.id);
    if (known.size > caps[map]) throw new Error('This script exceeds the portable shot data limit.');
    records.push({ map, id: parsed.id, fields: [], text: text.value });
  }
  const provenance: ShotProvenance[] = [];
  const importedShots = project.getMap<string>('importedShotIds');
  for (const [entry, targetId] of importedShots) {
    const parts = parseProvenanceKey(entry);
    if (!parts || parts[0] !== docId || !isUuid(targetId)) continue;
    const [, origSourceDoc, namespace, origId] = parts;
    if (!shotMaps.includes(namespace as MapName)) continue;
    provenance.push([origSourceDoc, namespace as MapName, origId, targetId]);
  }
  const lineProvenance: LineProvenance[] = [];
  const importedLines = project.getMap<string>('importedLineIds');
  for (const [entry, targetLineId] of importedLines) {
    const parts = parseKey(entry, 2);
    if (!parts || parts[0] !== docId || !isId(targetLineId)) continue;
    lineProvenance.push([parts[1], targetLineId]);
  }
  if (!records.length && !provenance.length && !lineProvenance.length && !replace) return null;
  const source = shotSources(script);
  const sceneOrder = new Map(source.scenes.map(scene => [scene.id, scene.index]));
  const hintIds = new Set(records.flatMap(row => row.fields.flatMap(([field, value]) =>
    (field === 'sourceSceneId' || field === 'lineId' || field.endsWith('/sceneId')) && typeof value === 'string' ? [value] : [])));
  const hints: Hint[] = [];
  for (const id of hintIds) {
    const line = source.printable.get(id);
    if (line) hints.push([id, sceneOrder.get(line.sceneId)!, line.order, line.type, line.hash]);
  }
  return {
    version: 1,
    sourceDocId: docId,
    records,
    hints,
    ...(provenance.length ? { provenance } : {}),
    ...(lineProvenance.length ? { lineProvenance } : {}),
  };
}

export function parseShots(raw: unknown): PortableShots {
  const value = raw as PortableShots | null;
  const fail = (): never => { throw new Error('Invalid or oversized portable shot list.'); };
  if (!value || value.version !== 1 || (value.sourceDocId !== undefined && !isId(value.sourceDocId)) || !Array.isArray(value.records) || !Array.isArray(value.hints) ||
      value.records.length > 410_000 || value.hints.length > 110_000) return fail();
  const seen = new Set<string>();
  const counts = new Map<MapName, number>();
  for (const row of value.records) {
    if (!row || !shotMaps.includes(row.map) || !isId(row.id) || !Array.isArray(row.fields) || row.fields.length > 510 ||
      (row.text !== undefined && (typeof row.text !== 'string' || row.text.length > productionLimits.hardStoredNote))) return fail();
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
  const hints = new Set<string>();
  for (const hint of value.hints) {
    if (!Array.isArray(hint) || hint.length !== 5 || !isId(hint[0]) || hints.has(hint[0]) ||
        ![hint[1], hint[2]].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000) ||
        !isId(hint[3]) || !isId(hint[4])) return fail();
    hints.add(hint[0]);
  }
  if (value.provenance !== undefined) {
    if (!Array.isArray(value.provenance) || value.provenance.length > 410_000) return fail();
    for (const entry of value.provenance) {
      if (!Array.isArray(entry) || entry.length !== 4 ||
          typeof entry[0] !== 'string' || entry[0].length > 120 ||
          !shotMaps.includes(entry[1]) || !isId(entry[2]) || !isUuid(entry[3])) return fail();
    }
  }
  if (value.lineProvenance !== undefined) {
    if (!Array.isArray(value.lineProvenance) || value.lineProvenance.length > 110_000) return fail();
    for (const entry of value.lineProvenance) {
      if (!Array.isArray(entry) || entry.length !== 2 || !isId(entry[0]) || !isId(entry[1])) return fail();
    }
  }
  return value;
}

export function removeShotScope(project: Doc, docId: string) {
  for (const map of shotMaps) {
    const root = project.getMap(map);
    for (const entry of root.keys()) if (parseKey(entry, 4)?.[0] === docId) root.delete(entry);
  }
  const importedShots = project.getMap('importedShotIds');
  for (const entry of importedShots.keys()) if (parseProvenanceKey(entry)?.[0] === docId) importedShots.delete(entry);
  const importedLines = project.getMap('importedLineIds');
  for (const entry of importedLines.keys()) if (parseKey(entry, 2)?.[0] === docId) importedLines.delete(entry);
  for (const name of project.share.keys()) {
    const colon = name.indexOf(':');
    const kind = name.slice(0, colon);
    if (kind !== 'shotNotes' && kind !== 'shotImageAlt') continue;
    const parts = parseKey(name.slice(colon + 1), 2);
    if (!parts || parts[0] !== docId) continue;
    const text = productionText(project, kind, docId, parts[1]);
    if (text?.length) text.delete(0, text.length);
  }
}

export function remapImportedShotIds(
  source: Doc,
  target: Doc,
  oldDocId: string,
  newDocId: string,
  idMap: ReadonlyMap<string, string>,
) {
  const srcImported = source.getMap<string>('importedShotIds');
  const dstImported = target.getMap<string>('importedShotIds');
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

export function restoreShots(ctx: PortableContext, value: PortableShots, mode: 'merge' | 'replace',
  options: { asset?: (id: string) => string; onlyShot?: string; origin?: unknown; preserveSourceIds?: boolean;
    scopeTexts?: (texts: NonNullable<ReturnType<typeof productionText>>[]) => void;
    outIds?: Map<string, string> } = {}) {
  const { project, docId, script } = ctx;
  const ids = options.outIds ?? new Map<string, string>();
  const inPlace = !!ctx.inPlace && !options.onlyShot;
  const existing = inPlace ? readRegisters(project, docId).data : undefined;
  const hasText = (kind: 'shotNotes' | 'shotImageAlt', id: string) => {
    if (!project.share.has(textRoot(kind, docId, id))) return false;
    const { value, invalid } = readText(project, kind, docId, id);
    return invalid || value.length > 0;
  };
  const sameDocument = inPlace && (value.sourceDocId === docId || (!value.sourceDocId &&
    value.records.some(row => row.map === 'shotFields' && (existing?.get(row.map)?.has(row.id) || hasText('shotNotes', row.id)))));
  const imported = !options.onlyShot ? project.getMap<string>('importedShotIds') : undefined;
  const importedLines = !options.onlyShot ? project.getMap<string>('importedLineIds') : undefined;
  const recorded = new Map<string, string>();
  const remap = (namespace: string, id: string) => {
    const k = key([namespace, id]);
    if (!ids.has(k)) {
      const preMapped = namespace === 'shotFields' && !options.onlyShot ? ctx.remapped?.get(k) : undefined;
      const provenance = key([docId, value.sourceDocId ?? '', namespace, id]);
      const previous = imported?.get(provenance);
      const record = shotMaps.some(map => map === namespace);
      const next = preMapped ?? (sameDocument && (record || namespace === 'generation' || namespace === 'unresolved line') ? id :
        record && isUuid(previous) ? previous : crypto.randomUUID());
      ids.set(k, next);
      if (imported && record && (mode === 'replace' || previous !== next)) recorded.set(provenance, next);
      if (namespace === 'shotFields' && !options.onlyShot) ctx.remapped?.set(k, next);
    }
    return ids.get(k)!;
  };
  const source = shotSources(script);
  const hints = new Map(value.hints.map(hint => [hint[0], hint]));
  const byOrder = new Map(source.scenes.map(scene => [scene.id, new Map<number, string>()]));
  for (const [id, line] of source.printable) byOrder.get(line.sceneId)?.set(line.order, id);
  const mapping = sourceLineMapping(script);
  const mappedLines = new Map<string, string>();
  const mapLine = (id: string) => {
    if (options.preserveSourceIds) return id;
    const mapped = mapping?.get(id);
    if (mapped && source.lines.has(mapped)) return mapped;
    if (!mapping && source.lines.has(id)) return id;
    const cached = mappedLines.get(id);
    if (cached) return cached;
    const hint = hints.get(id);
    const [, sceneIndex, order, type, hash] = hint ?? [];
    const scene = sceneIndex === undefined ? undefined : source.scenes[sceneIndex];
    const match = scene && order !== undefined ? byOrder.get(scene.id)?.get(order) : undefined;
    const current = match ? source.printable.get(match) : undefined;
    const unique = current && current.type === type && current.hash === hash &&
      scene?.lineIds.filter(lineId => {
        const candidate = source.printable.get(lineId);
        return candidate?.type === type && candidate?.hash === hash;
      }).length === 1;
    const next = match && unique ? match : remap('unresolved line', id);
    mappedLines.set(id, next);
    return next;
  };

  // Track occupied shot positions per scene so merged/duplicated/restored shots
  // never collide and live shot order is preserved even when deleted shots share positions.
  const scenePositions = new Map<string, string[]>();
  const occupiedPositions = new Map<string, Set<string>>();
  if (mode === 'merge') {
    const existingShots = (existing ?? readRegisters(project, docId).data).get('shotFields');
    if (existingShots) {
      for (const fields of existingShots.values()) {
        const sceneId = fields.get('sourceSceneId');
        const position = fields.get('position');
        if (typeof sceneId !== 'string' || typeof position !== 'string') continue;
        let used = occupiedPositions.get(sceneId);
        if (!used) occupiedPositions.set(sceneId, used = new Set());
        used.add(position);
        if (fields.get('deleted') !== true && fields.get('exists') === true) {
          let list = scenePositions.get(sceneId);
          if (!list) scenePositions.set(sceneId, list = []);
          list.push(position);
        }
      }
      for (const list of scenePositions.values()) list.sort(compare);
    }
  }

  // Order records so live shotFields are processed first in (position, id) order,
  // followed by deleted/incomplete shotFields, followed by dependent maps.
  const fieldMaps = new Map<RecordData, Map<string, Scalar>>();
  for (const row of value.records) fieldMaps.set(row, new Map(row.fields));
  const isLiveShot = (row: RecordData) => {
    if (row.map !== 'shotFields') return false;
    const fields = fieldMaps.get(row)!;
    return fields.get('exists') === true && fields.get('deleted') !== true;
  };
  const liveShots = value.records.filter(isLiveShot).sort((a, b) => {
    const posA = String(fieldMaps.get(a)!.get('position') ?? '');
    const posB = String(fieldMaps.get(b)!.get('position') ?? '');
    return compare(posA, posB) || compare(a.id, b.id);
  });
  const otherRows = value.records.filter(row => !isLiveShot(row));
  const orderedRows = [...liveShots, ...otherRows];

  // Track upcoming incoming live positions per scene so colliding live shots stay in order.
  const incomingLivePositions = new Map<string, string[]>();
  const lastLiveAssigned = new Map<string, string>();
  for (const row of liveShots) {
    const fields = fieldMaps.get(row)!;
    const rawSceneId = fields.get('sourceSceneId');
    const pos = fields.get('position');
    if (typeof rawSceneId !== 'string' || typeof pos !== 'string') continue;
    const mappedSceneId = mapLine(rawSceneId);
    let list = incomingLivePositions.get(mappedSceneId);
    if (!list) incomingLivePositions.set(mappedSceneId, list = []);
    list.push(pos);
  }

  const allocShotPosition = (sceneId: string, originalPos: string, afterOriginal: boolean, isLive: boolean): string => {
    let used = occupiedPositions.get(sceneId);
    if (!used) occupiedPositions.set(sceneId, used = new Set());
    let list = scenePositions.get(sceneId);
    if (!list) scenePositions.set(sceneId, list = []);
    const record = (pos: string) => {
      used!.add(pos);
      if (isLive) {
        list!.push(pos);
        list!.sort(compare);
        lastLiveAssigned.set(sceneId, pos);
      }
      return pos;
    };
    const appendAfterMax = () => {
      let max: string | null = null;
      for (const p of used!) if (!max || compare(p, max) > 0) max = p;
      return record(positionBetween(max, null));
    };
    if (afterOriginal) {
      const next = list.find(pos => compare(pos, originalPos) > 0) ?? null;
      try {
        return record(jitteredPositionBetween(originalPos, next, used));
      } catch {
        return appendAfterMax();
      }
    }
    if (isLive) {
      const prevLive = lastLiveAssigned.get(sceneId) ?? null;
      if (!used.has(originalPos) && (prevLive === null || compare(originalPos, prevLive) > 0)) {
        return record(originalPos);
      }
      const lo = prevLive !== null && compare(prevLive, originalPos) >= 0 ? prevLive : originalPos;
      const incoming = incomingLivePositions.get(sceneId) ?? [];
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
  const onlyShot = options.onlyShot;
  for (const row of orderedRows) {
    const fields = fieldMaps.get(row)!;
    const owner = row.map === 'shotFields' ? row.id : fields.get('shotId');
    if (onlyShot && owner !== onlyShot) continue;
    const mappedOwner = typeof owner === 'string' ? remap('shotFields', owner) : undefined;
    if (mode === 'merge' && typeof owner === 'string' && mappedOwner) {
      if (existing?.get('shotFields')?.has(mappedOwner)) continue;
      if (hasText('shotNotes', mappedOwner)) continue;
      if (imported?.get(key([docId, value.sourceDocId ?? '', 'shotFields', owner])) === mappedOwner) continue;
    }
    const id = remap(row.map, row.id);
    if (mode === 'merge') {
      if (existing?.get(row.map)?.has(id)) continue;
      if (imported?.get(key([docId, value.sourceDocId ?? '', row.map, row.id])) === id) continue;
      if (row.map === 'shotImageFields' && hasText('shotImageAlt', id)) continue;
    }
    const rawSceneId = row.map === 'shotFields' ? fields.get('sourceSceneId') : undefined;
    const mappedSceneId = typeof rawSceneId === 'string' ? mapLine(rawSceneId) : '';
    const liveRow = isLiveShot(row);
    for (const [field, scalar] of row.fields) {
      let fieldName = field, next = scalar;
      if (typeof scalar === 'string') {
        if (field === 'shotId') next = remap('shotFields', scalar);
        if (field === 'anchorGeneration' || field === 'generation') next = remap('generation', scalar);
        if (field === 'sourceSceneId' || field === 'lineId' || field.endsWith('/sceneId')) next = mapLine(scalar);
        if (field === 'reviewId') next = remap('productionReviews', scalar);
        if (field === 'assetId' && options.asset) next = options.asset(scalar);
        if (field === 'title' && onlyShot) next = (scalar || 'Untitled').slice(0, 113) + ' (copy)';
        if (row.map === 'shotFields' && field === 'position' && mode === 'merge' && mappedSceneId) {
          next = allocShotPosition(mappedSceneId, scalar, !!onlyShot, liveRow);
        }
      }
      if (row.map === 'productionReviews' && field.startsWith('line/')) {
        const [, ref, suffix] = field.split('/');
        if (isUuid(ref)) fieldName = 'line/' + remap('shotRefFields', ref) + '/' + suffix;
      }
      writes.push([row.map, id, fieldName, next]);
    }
    if (row.text) {
      const text = productionText(project, row.map === 'shotFields' ? 'shotNotes' : 'shotImageAlt', docId, id);
      if (!text) throw new Error('Invalid shared text in destination.');
      texts.push([text, row.text]);
    }
  }

  const restoredProvenance = new Map<string, string>();
  if (imported && value.provenance?.length) {
    for (const [origSourceDoc, namespace, origId, oldTargetId] of value.provenance) {
      const mappedTarget = ids.get(key([namespace, oldTargetId])) ?? (sameDocument ? oldTargetId : undefined);
      if (!mappedTarget || !isUuid(mappedTarget)) continue;
      const provKey = key([docId, origSourceDoc, namespace, origId]);
      if (mode === 'replace' || (!imported.has(provKey) && !recorded.has(provKey))) {
        restoredProvenance.set(provKey, mappedTarget);
      }
    }
  }
  const restoredLineProvenance = new Map<string, string>();
  if (importedLines && value.lineProvenance?.length) {
    for (const [origLineId, oldTargetLineId] of value.lineProvenance) {
      const mappedLineId = options.preserveSourceIds
        ? oldTargetLineId
        : (mapping?.get(oldTargetLineId) ?? (source.lines.has(oldTargetLineId) ? oldTargetLineId : (sameDocument ? oldTargetLineId : undefined)));
      if (!mappedLineId || !isId(mappedLineId)) continue;
      const lineKey = key([docId, origLineId]);
      if (mode === 'replace' || !importedLines.has(lineKey)) {
        restoredLineProvenance.set(lineKey, mappedLineId);
      }
    }
  }

  options.scopeTexts?.(texts.map(([text]) => text));
  if (
    mode === 'merge' &&
    writes.length === 0 &&
    texts.length === 0 &&
    recorded.size === 0 &&
    restoredProvenance.size === 0 &&
    restoredLineProvenance.size === 0
  ) {
    return onlyShot ? remap('shotFields', onlyShot) : undefined;
  }
  writeFields(project, docId, writes, options.origin, () => {
    for (const [k, id] of restoredProvenance) imported?.set(k, id);
    for (const [k, id] of recorded) imported?.set(k, id);
    for (const [k, id] of restoredLineProvenance) importedLines?.set(k, id);
    for (const [text, content] of texts) text.insert(0, content);
  }, mode === 'replace' ? () => removeShotScope(project, docId) : undefined);
  return onlyShot ? remap('shotFields', onlyShot) : undefined;
}
