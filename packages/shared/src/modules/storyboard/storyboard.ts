import { publicFields } from '../../production/publicFields.js';
import type { Doc, Text as YText } from 'yjs';
import {
  compare, isId, isUuid, jitteredPositionBetween, limits, parseProductionText, positionBetween, productionText,
  projectShots, readRegisters, readText, reorderPositions, spacePositionsAt, writeFields,
  type FieldWrite, type Scalar, type Shot, type ShotSources,
} from '@inkwell/shared/modules/shot-list';

export const storyboardMaps = ['storyboardFields', 'frameFields'] as const;
export type StoryboardMap = typeof storyboardMaps[number];

type Fields = Map<string, Scalar>;
const str = (fields: Fields, field: string) => {
  const value = fields.get(field);
  return typeof value === 'string' ? value : '';
};
const ordered = (a: { id: string; position: string }, b: typeof a) =>
  compare(a.position, b.position) || compare(a.id, b.id);

function bounded(records: Map<string, Fields>, max: number) {
  return [...records].sort(([a], [b]) => compare(a, b)).slice(0, max);
}

export type FrameOwnerStatus = 'active' | 'deleted-shot' | 'removed-source' | 'missing-shot';

export interface Frame {
  id: string;
  shotId: string;
  position: string;
  assetId: string | null;
  assetOperation?: string;
  assetConflicts?: string[];
  caption: string;
  alt: string;
  deleted: boolean;
  incomplete: boolean;
  ownerStatus: FrameOwnerStatus;
  active: boolean;
  ordinal: number;
  label: string;
}

export interface StoryboardGroup {
  shot: Shot;
  frames: Frame[];
}

export function projectStoryboard(doc: Doc, docId: string, source: ShotSources | null) {
  const shotProjection = projectShots(doc, docId, source);
  const { data, invalid, operations, latest, blocked, frameAssetOperations, frameAssetConflicts } = readRegisters(doc, docId, storyboardMaps);
  const boardFields = data.get('storyboardFields')!.get(docId);
  const frameFields = new Map(data.get('frameFields')!);
  const boardExists = boardFields?.get('exists') === true;
  const title = boardFields ? str(boardFields, 'title') : '';
  let oversizedText = 0;
  let warnings = shotProjection.warnings + invalid + Number(latest[0] > Date.now() + 86_400_000);

  // Discover orphaned frames that still have non-empty (or invalid) caption/alt text
  // even when all frameFields entries were undone by another peer.
  for (const rootName of doc.share.keys()) {
    const parsed = parseProductionText(rootName);
    if (!parsed || parsed.docId !== docId) continue;
    if (parsed.kind !== 'frameCaption' && parsed.kind !== 'frameAlt') continue;
    if (frameFields.has(parsed.id)) continue;
    const content = readText(doc, parsed.kind, docId, parsed.id);
    if (content.value.length > 0 || content.invalid) {
      frameFields.set(parsed.id, new Map());
    }
  }

  if (frameFields.size > limits.frames) warnings++;

  const shotById = new Map(shotProjection.shots.map((shot, index) => [shot.id, { shot, index }]));
  const frames: Frame[] = bounded(frameFields, limits.frames).filter(([, fields]) => fields.get('exists') !== false).map(([id, fields]) => {
    const exists = fields.get('exists') === true;
    const deleted = fields.get('deleted') === true;
    const shotId = str(fields, 'shotId');
    const position = str(fields, 'position');
    const rawAsset = fields.get('assetId');
    const assetId = typeof rawAsset === 'string' && isUuid(rawAsset) ? rawAsset : null;
    if (rawAsset !== undefined && rawAsset !== null && assetId === null) warnings++;
    const incomplete = !exists || !shotId || !position;
    const caption = readText(doc, 'frameCaption', docId, id);
    const alt = readText(doc, 'frameAlt', docId, id);
    warnings += Number(caption.invalid) + Number(alt.invalid);
    oversizedText += Number(!!caption.overLimit) + Number(!!alt.overLimit);
    const ownerEntry = shotById.get(shotId);
    const owner = ownerEntry?.shot;
    const ownerStatus: FrameOwnerStatus = !owner ? 'missing-shot'
      : owner.active ? 'active'
      : owner.deleted ? 'deleted-shot'
      : 'removed-source';
    const active = !deleted && !incomplete && ownerStatus === 'active';
    return {
      id, shotId, position, assetId, assetOperation: frameAssetOperations.get(id), assetConflicts: frameAssetConflicts.get(id),
      caption: caption.value, alt: alt.value,
      deleted, incomplete, ownerStatus, active, ordinal: 0, label: '',
    };
  });

  frames.sort((a, b) =>
    (shotById.get(a.shotId)?.index ?? Infinity) - (shotById.get(b.shotId)?.index ?? Infinity) ||
    compare(a.shotId, b.shotId) || ordered(a, b));

  const ordinals = new Map<string, number>();
  for (const frame of frames) {
    if (frame.deleted || frame.incomplete) continue;
    const ordinal = (ordinals.get(frame.shotId) ?? 0) + 1;
    ordinals.set(frame.shotId, ordinal);
    frame.ordinal = ordinal;
    const shotLabel = shotById.get(frame.shotId)?.shot.label;
    frame.label = shotLabel ? `${shotLabel}.${ordinal}` : `Frame ${ordinal}`;
  }

  const byShot = new Map<string, Frame[]>();
  for (const frame of frames) {
    if (!frame.active) continue;
    let list = byShot.get(frame.shotId);
    if (!list) byShot.set(frame.shotId, list = []);
    list.push(frame);
  }
  const groups: StoryboardGroup[] = shotProjection.active.map(shot => ({
    shot,
    frames: byShot.get(shot.id) ?? [],
  }));
  const active = groups.flatMap(group => group.frames);
  const recovery = frames.filter(frame => !frame.active);

  return {
    title,
    exists: boardExists,
    groups,
    frames,
    active,
    recovery,
    shots: shotProjection.shots,
    activeShots: shotProjection.active,
    recoveryShots: shotProjection.recovery,
    warnings,
    oversizedText: oversizedText + shotProjection.oversizedText,
    blocked,
    operations: shotProjection.operations + operations,
  };
}

export type StoryboardProjection = ReturnType<typeof projectStoryboard>;

export function summarizeStoryboard(
  groups: readonly StoryboardGroup[],
  options: { pendingFrameIds?: ReadonlySet<string> } = {},
) {
  let frameCount = 0, blankFrameCount = 0, imageFrameCount = 0, needsReviewShotCount = 0;
  const activeShotFrameCount = new Map<string, number>();
  const pending = options.pendingFrameIds;
  for (const group of groups) {
    if (!group.shot.active) continue;
    const hasOnlyRecovery = group.frames.length > 0 && group.frames.every(frame => !frame.active);
    if (!hasOnlyRecovery && !activeShotFrameCount.has(group.shot.id)) {
      activeShotFrameCount.set(group.shot.id, 0);
      if (group.shot.flags.length > 0) needsReviewShotCount++;
    }
    for (const frame of group.frames) {
      if (!frame.active) continue;
      if (!activeShotFrameCount.has(group.shot.id)) {
        activeShotFrameCount.set(group.shot.id, 0);
        if (group.shot.flags.length > 0) needsReviewShotCount++;
      }
      activeShotFrameCount.set(group.shot.id, activeShotFrameCount.get(group.shot.id)! + 1);
      frameCount++;
      if (frame.assetId !== null) imageFrameCount++;
      else if (!pending?.has(frame.id)) blankFrameCount++;
    }
  }
  let emptyShotCount = 0;
  for (const count of activeShotFrameCount.values()) {
    if (count === 0) emptyShotCount++;
  }
  return {
    shotCount: activeShotFrameCount.size,
    frameCount,
    blankFrameCount,
    imageFrameCount,
    emptyShotCount,
    needsReviewShotCount,
  };
}

export function makeRecoveryGroups(
  recovery: readonly Frame[],
  shotById: ReadonlyMap<string, Shot>,
): StoryboardGroup[] {
  const byShot = new Map<string, Frame[]>();
  for (const frame of recovery) {
    let list = byShot.get(frame.shotId);
    if (!list) byShot.set(frame.shotId, list = []);
    list.push(frame);
  }
  const groups: StoryboardGroup[] = [];
  for (const [shotId, frames] of byShot) {
    const existing = shotById.get(shotId);
    const shot: Shot = existing ?? {
      id: shotId,
      sceneId: '',
      generation: '',
      position: '',
      title: 'Missing shot',
      size: 'unspecified',
      angle: 'unspecified',
      movement: 'unspecified',
      lensMm: null,
      equipment: ['', '', '', ''],
      estimatedMinutes: null,
      deleted: false,
      incomplete: true,
      refs: [],
      reviewId: '',
      saved: undefined,
      scene: undefined,
      flags: [],
      changedLines: [],
      unresolved: true,
      active: false,
      label: 'Recovery',
      notes: '',
      images: [],
    };
    groups.push({ shot, frames });
  }
  return groups;
}

const frameShareFields = publicFields({ ordinal: '', assetId: 'frame images', caption: 'frame captions', alt: 'image descriptions' });
const storyboardGroupShareFields = publicFields({
  shotLabel: 'active shot labels', shotTitle: 'shot titles', sceneNumber: 'scene headings and numbers',
  sceneHeading: 'scene headings and numbers', needsReview: 'review status', frames: frameShareFields,
});
export const storyboardShareFields = publicFields({
  title: 'the board title', shotCount: 'shot and frame counts', frameCount: '', blankFrameCount: '',
  imageFrameCount: '', emptyShotCount: '', needsReviewShotCount: '', groups: storyboardGroupShareFields,
});

export function publicStoryboard(projection: Pick<StoryboardProjection, 'title' | 'groups'>, fallbackTitle: string) {
  const activeGroups = projection.groups.filter(group => group.shot.active);
  return storyboardShareFields.pick({
    title: projection.title || fallbackTitle,
    ...summarizeStoryboard(activeGroups),
    groups: activeGroups.map(group => storyboardGroupShareFields.pick({
      shotLabel: group.shot.label,
      shotTitle: group.shot.title,
      sceneNumber: group.shot.scene!.number,
      sceneHeading: group.shot.scene!.heading,
      needsReview: group.shot.flags.length > 0,
      frames: group.frames.filter(frame => frame.active).map(frame => frameShareFields.pick(frame)),
    })),
  });
}
export type PublicStoryboard = ReturnType<typeof publicStoryboard>;

function shotPositions(frameFields: Map<string, Fields>, shotId: string, excludeFrameId?: string) {
  const occupied = new Set<string>();
  const nonLiveOccupied = new Set<string>();
  const live: string[] = [];
  const liveFrames: { id: string; position: string }[] = [];
  for (const [id, fields] of frameFields) {
    if (id === excludeFrameId) continue;
    if (fields.get('shotId') !== shotId) continue;
    const pos = fields.get('position');
    if (typeof pos !== 'string') continue;
    occupied.add(pos);
    if (fields.get('exists') === true && fields.get('deleted') !== true) {
      live.push(pos);
      liveFrames.push({ id, position: pos });
    } else {
      nonLiveOccupied.add(pos);
    }
  }
  live.sort(compare);
  liveFrames.sort(ordered);
  return { occupied, nonLiveOccupied, live, liveFrames };
}

function allocPositionAfter(occupied: Set<string>, live: string[], afterPos: string | null): string {
  const appendAfterMax = () => {
    let max: string | null = null;
    for (const p of occupied) if (!max || compare(p, max) > 0) max = p;
    try {
      return jitteredPositionBetween(max, null, occupied);
    } catch {
      return positionBetween(max, null);
    }
  };
  if (afterPos !== null) {
    const next = live.find(pos => compare(pos, afterPos) > 0) ?? null;
    try {
      return jitteredPositionBetween(afterPos, next, occupied);
    } catch {
      // Fall back to appending when the gap between neighbors is exhausted.
    }
  }
  return appendAfterMax();
}

export function setStoryboardTitle(doc: Doc, docId: string, title: string, origin?: unknown) {
  if (!isId(docId)) throw new Error('Invalid script identifier.');
  writeFields(doc, docId, [
    ['storyboardFields', docId, 'exists', true],
    ['storyboardFields', docId, 'title', title.slice(0, 120)],
  ], origin);
}

export function createFrame(
  doc: Doc,
  docId: string,
  shotId: string,
  options: {
    id?: string;
    assetId?: string | null;
    beforePosition?: string | null;
    afterPosition?: string | null;
    caption?: string;
    alt?: string;
    scopeTexts?: (texts: YText[]) => void;
  } = {},
  origin?: unknown,
): string {
  const { data } = readRegisters(doc, docId, ['shotFields', 'storyboardFields', 'frameFields']);
  const shot = data.get('shotFields')!.get(shotId);
  if (!shot || shot.get('exists') !== true || shot.get('deleted') === true) {
    throw new Error('This shot is unavailable.');
  }
  const frameFields = data.get('frameFields')!;
  if (frameFields.size >= limits.frames) {
    throw new Error('This script has reached its storyboard frame limit.');
  }
  const assetId = options.assetId ?? null;
  if (assetId !== null && !isUuid(assetId)) {
    throw new Error('Invalid image identifier.');
  }
  const id = options.id ?? crypto.randomUUID();
  if (!isId(id)) throw new Error('Invalid frame identifier.');
  const { occupied, live } = shotPositions(frameFields, shotId);
  const position = (options.beforePosition !== undefined || options.afterPosition !== undefined)
    ? jitteredPositionBetween(options.afterPosition ?? null, options.beforePosition ?? null, occupied)
    : allocPositionAfter(occupied, live, null);

  const writes: FieldWrite[] = [
    ['frameFields', id, 'exists', true],
    ['frameFields', id, 'deleted', false],
    ['frameFields', id, 'shotId', shotId],
    ['frameFields', id, 'position', position],
    ['frameFields', id, 'assetId', assetId],
  ];
  if (data.get('storyboardFields')!.get(docId)?.get('exists') !== true) {
    writes.unshift(['storyboardFields', docId, 'exists', true]);
  }
  const texts: [YText, string][] = [];
  if (options.caption) {
    const captionText = productionText(doc, 'frameCaption', docId, id);
    if (!captionText) throw new Error('Invalid frame caption text.');
    texts.push([captionText, options.caption]);
  }
  if (options.alt) {
    const altText = productionText(doc, 'frameAlt', docId, id);
    if (!altText) throw new Error('Invalid frame description text.');
    texts.push([altText, options.alt]);
  }
  if (texts.length) options.scopeTexts?.(texts.map(([text]) => text));
  writeFields(doc, docId, writes, origin, texts.length ? () => {
    for (const [text, content] of texts) text.insert(0, content);
  } : undefined);
  return id;
}

export function moveFrame(
  doc: Doc,
  docId: string,
  frameId: string,
  targetShotId: string,
  beforePos: string | null,
  afterPos: string | null,
  origin?: unknown,
) {
  const { data } = readRegisters(doc, docId, ['shotFields', 'storyboardFields', 'frameFields']);
  const frameFields = data.get('frameFields')!;
  const frame = frameFields.get(frameId);
  const hasOrphanText = !frame && (
    readText(doc, 'frameCaption', docId, frameId).value.length > 0 ||
    readText(doc, 'frameAlt', docId, frameId).value.length > 0
  );
  if ((!frame && !hasOrphanText) || frame?.get('deleted') === true) {
    throw new Error('This frame is unavailable.');
  }
  const shot = data.get('shotFields')!.get(targetShotId);
  if (!shot || shot.get('exists') !== true || shot.get('deleted') === true) {
    throw new Error('Choose a live shot in this script.');
  }
  const { occupied } = shotPositions(frameFields, targetShotId, frameId);
  const position = jitteredPositionBetween(beforePos, afterPos, occupied);
  const writes: FieldWrite[] = [['frameFields', frameId, 'position', position]];
  if (frame?.get('shotId') !== targetShotId) {
    writes.unshift(['frameFields', frameId, 'shotId', targetShotId]);
  }
  if (frame?.get('exists') !== true) {
    writes.unshift(['frameFields', frameId, 'exists', true], ['frameFields', frameId, 'deleted', false]);
    // Establish a live baseline for an attachment surviving undo of frame creation.
    writes.push(['frameFields', frameId, 'assetId', frame?.get('assetId') ?? null]);
    if (data.get('storyboardFields')!.get(docId)?.get('exists') !== true) {
      writes.unshift(['storyboardFields', docId, 'exists', true]);
    }
  }
  writeFields(doc, docId, writes, origin);
}

export function reorderFrames(
  doc: Doc,
  docId: string,
  frameId: string,
  targetShotId: string,
  targetIndex: number,
  origin?: unknown,
) {
  const { data } = readRegisters(doc, docId, ['shotFields', 'frameFields']);
  const frameFields = data.get('frameFields')!;
  const frame = frameFields.get(frameId);
  if (!frame || frame.get('exists') !== true || frame.get('deleted') === true) {
    throw new Error('This frame is unavailable.');
  }
  const shot = data.get('shotFields')!.get(targetShotId);
  if (!shot || shot.get('exists') !== true || shot.get('deleted') === true) {
    throw new Error('Choose a live shot in this script.');
  }
  const sameShot = frame.get('shotId') === targetShotId;
  const { nonLiveOccupied, liveFrames } = shotPositions(frameFields, targetShotId);
  let updates: { id: string; position: string }[];
  if (sameShot) {
    const from = liveFrames.findIndex(item => item.id === frameId);
    if (from < 0) throw new Error('This frame is unavailable.');
    const clampedTo = Math.max(0, Math.min(liveFrames.length - 1, targetIndex));
    if (from === clampedTo) return;
    updates = reorderPositions(liveFrames, from, clampedTo, nonLiveOccupied);
  } else {
    const clampedTo = Math.max(0, Math.min(liveFrames.length, targetIndex));
    const desired = [...liveFrames];
    desired.splice(clampedTo, 0, { id: frameId, position: str(frame, 'position') });
    updates = spacePositionsAt(desired, clampedTo, nonLiveOccupied);
  }
  const writes: FieldWrite[] = updates.map(u => ['frameFields', u.id, 'position', u.position]);
  if (!sameShot) writes.unshift(['frameFields', frameId, 'shotId', targetShotId]);
  writeFields(doc, docId, writes, origin);
}

export function setFrameAsset(doc: Doc, docId: string, frameId: string, assetId: string | null, origin?: unknown, attachmentAfter?: string, chosenAt?: number) {
  if (assetId !== null && !isUuid(assetId)) throw new Error('Invalid image identifier.');
  const { data } = readRegisters(doc, docId, ['frameFields']);
  const frame = data.get('frameFields')!.get(frameId);
  if (!frame || frame.get('exists') !== true || frame.get('deleted') === true) {
    throw new Error('Restore this frame before changing its image.');
  }
  writeFields(doc, docId, [['frameFields', frameId, 'assetId', assetId]], origin, undefined, undefined, attachmentAfter, chosenAt);
}

export function setFrameDeleted(doc: Doc, docId: string, frameId: string, deleted: boolean, origin?: unknown) {
  const { data } = readRegisters(doc, docId, ['frameFields']);
  const frame = data.get('frameFields')!.get(frameId);
  if (!frame || frame.get('exists') !== true) {
    throw new Error('This frame is unavailable.');
  }
  writeFields(doc, docId, [['frameFields', frameId, 'deleted', deleted]], origin);
}

export function dismissRecoveredFrame(doc: Doc, docId: string, frameId: string, origin?: unknown) {
  const frame = projectStoryboard(doc, docId, null).frames.find(item => item.id === frameId);
  if (!frame?.incomplete) throw new Error('This frame no longer needs recovery.');
  writeFields(doc, docId, [['frameFields', frameId, 'exists', false]], origin);
}

export function duplicateFrame(
  doc: Doc,
  docId: string,
  frameId: string,
  options: { origin?: unknown; scopeTexts?: (texts: YText[]) => void } = {},
): string {
  const { data } = readRegisters(doc, docId, ['shotFields', 'frameFields']);
  const frameFields = data.get('frameFields')!;
  const source = frameFields.get(frameId);
  if (!source || source.get('exists') !== true || source.get('deleted') === true) {
    throw new Error('This frame is unavailable.');
  }
  if (frameFields.size >= limits.frames) {
    throw new Error('This script has reached its storyboard frame limit.');
  }
  const shotId = str(source, 'shotId');
  const shot = data.get('shotFields')!.get(shotId);
  if (!shot || shot.get('exists') !== true || shot.get('deleted') === true) {
    throw new Error('Restore the shot before duplicating this frame.');
  }
  const originalPos = str(source, 'position');
  const rawAsset = source.get('assetId');
  const assetId = typeof rawAsset === 'string' && isUuid(rawAsset) ? rawAsset : null;
  const caption = readText(doc, 'frameCaption', docId, frameId);
  const alt = readText(doc, 'frameAlt', docId, frameId);
  if (caption.invalid || alt.invalid) {
    throw new Error('Repair invalid frame text before duplicating.');
  }
  const { occupied, live } = shotPositions(frameFields, shotId);
  const position = allocPositionAfter(occupied, live, originalPos || null);
  const id = crypto.randomUUID();
  const texts: [YText, string][] = [];
  if (caption.value) {
    const text = productionText(doc, 'frameCaption', docId, id);
    if (!text) throw new Error('Invalid frame caption text.');
    texts.push([text, caption.value]);
  }
  if (alt.value) {
    const text = productionText(doc, 'frameAlt', docId, id);
    if (!text) throw new Error('Invalid frame description text.');
    texts.push([text, alt.value]);
  }
  if (texts.length) options.scopeTexts?.(texts.map(([text]) => text));
  writeFields(doc, docId, [
    ['frameFields', id, 'exists', true],
    ['frameFields', id, 'deleted', false],
    ['frameFields', id, 'shotId', shotId],
    ['frameFields', id, 'position', position],
    ['frameFields', id, 'assetId', assetId],
  ], options.origin, texts.length ? () => {
    for (const [text, content] of texts) text.insert(0, content);
  } : undefined);
  return id;
}
