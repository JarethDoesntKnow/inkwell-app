import { publicFields } from '../../production/publicFields.js';
import type { Doc } from 'yjs';
import { csvCell } from '@inkwell/shared/kernel';
import { sceneChanges, type SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import type { ShotSources } from './lineRefs.js';
import { shotSelection } from './lineRefs.js';
import {
  compare, equipment, key, limits, parseProductionText, positionBetween, presets, readRegisters, readText, writeFields,
  type FieldWrite, type Scalar,
} from './registers.js';

type Fields = Map<string, Scalar>;
const str = (fields: Fields, field: string) => {
  const value = fields.get(field);
  return typeof value === 'string' ? value : '';
};
const number = (fields: Fields, field: string) => {
  const value = fields.get(field);
  return typeof value === 'number' ? value : null;
};
const ordered = (a: { id: string; position: string }, b: typeof a) =>
  compare(a.position, b.position) || compare(a.id, b.id);
const sceneSnapshot = (review: Fields): SceneSnapshot => ({
  number: str(review, 'scene.number'), heading: str(review, 'scene.heading'),
  hash: str(review, 'scene.hash'), omitted: review.get('scene.omitted') === true,
});

function bounded(records: Map<string, Fields>, max: number) {
  return [...records].sort(([a], [b]) => compare(a, b)).slice(0, max);
}

export function projectShots(doc: Doc, docId: string, source: ShotSources | null) {
  const { data, invalid, operations, latest, compareReviews } = readRegisters(doc, docId);
  const shotFields = new Map(data.get('shotFields')!);
  const refFields = data.get('shotRefFields')!;
  const imageFields = data.get('shotImageFields')!;
  const reviews = data.get('productionReviews')!;

  // Discover orphaned shots that still have non-empty (or invalid) notes text
  // even when all shotFields entries were undone by another peer.
  let oversizedText = 0;
  const imageDescriptions: { id: string; root: string; text: string }[] = [];
  for (const rootName of doc.share.keys()) {
    const parsed = parseProductionText(rootName);
    if (!parsed || parsed.docId !== docId || !['shotNotes', 'shotImageAlt'].includes(parsed.kind)) continue;
    const content = readText(doc, parsed.kind, docId, parsed.id);
    oversizedText += Number(!!content.overLimit);
    if (parsed.kind === 'shotImageAlt') {
      if (content.value) imageDescriptions.push({ id: parsed.id, root: rootName, text: content.value });
      continue;
    }
    if (shotFields.has(parsed.id)) continue;
    if (content.value.length > 0 || content.invalid) {
      shotFields.set(parsed.id, new Map());
    }
  }

  const reviewValid = (candidate: Fields | undefined): candidate is Fields => !!candidate &&
    candidate.get('exists') === true && candidate.get('complete') === true &&
    ['scene.present', 'scene.number', 'scene.heading', 'scene.hash', 'scene.omitted'].every(field => candidate.has(field));
  const latestReview = new Map<string, string>();
  for (const [id, fields] of reviews) {
    if (!reviewValid(fields)) continue;
    const scope = key([str(fields, 'shotId'), str(fields, 'anchorGeneration')]);
    const previous = latestReview.get(scope);
    if (!previous || compareReviews(id, previous) > 0) latestReview.set(scope, id);
  }
  const references = new Map<string, { id: string; lineId: string; position: string }[]>();
  const orphanReferences = new Map<string, { id: string; lineId: string; position: string }[]>();
  const attachments = new Map<string, { id: string; assetId: string; position: string; alt: string }[]>();
  const sceneIds = new Map(source?.scenes.map(scene => [scene.id, scene.index]));
  let warnings = invalid + Number(latest[0] > Date.now() + 86_400_000);
  for (const [id, fields] of bounded(refFields, limits.refs)) {
    if (fields.get('exists') !== true || fields.get('deleted') === true) continue;
    const shotId = str(fields, 'shotId'), generation = str(fields, 'generation');
    const lineId = str(fields, 'lineId'), position = str(fields, 'position');
    if (!shotId || !generation || !lineId || !position) { warnings++; continue; }
    const group = key([shotId, generation]);
    const rows = references.get(group) ?? [];
    if (!references.has(group)) references.set(group, rows);
    const ref = { id, lineId, position };
    rows.push(ref);
    if (!shotFields.get(shotId)?.has('exists')) {
      if (!shotFields.has(shotId)) shotFields.set(shotId, new Map());
      const orphaned = orphanReferences.get(shotId) ?? [];
      if (!orphanReferences.has(shotId)) orphanReferences.set(shotId, orphaned);
      orphaned.push(ref);
    }
  }
  for (const [id, fields] of bounded(imageFields, limits.shots * limits.images)) {
    if (fields.get('exists') !== true || fields.get('deleted') === true) continue;
    const shotId = str(fields, 'shotId'), position = str(fields, 'position'), assetId = str(fields, 'assetId');
    if (!shotId || !position || !assetId) { warnings++; continue; }
    const rows = attachments.get(shotId) ?? [];
    if (!attachments.has(shotId)) attachments.set(shotId, rows);
    if (rows.length >= limits.images) { warnings++; continue; }
    const alt = readText(doc, 'shotImageAlt', docId, id);
    warnings += Number(alt.invalid);
    rows.push({ id, assetId, position, alt: alt.value });
    if (!shotFields.has(shotId)) shotFields.set(shotId, new Map());
  }
  if (shotFields.size > limits.shots || refFields.size > limits.refs || imageFields.size > limits.shots * limits.images) warnings++;
  const shots = bounded(shotFields, limits.shots).filter(([, fields]) => fields.get('exists') !== false).map(([id, fields]) => {
    const sceneId = str(fields, 'sourceSceneId'), generation = str(fields, 'anchorGeneration');
    const position = str(fields, 'position');
    let reviewId = str(fields, 'reviewId');
    const seen = new Set<string>();
    const refs = (references.get(key([id, generation])) ?? orphanReferences.get(id) ?? [])
      .filter(ref => !seen.has(ref.lineId) && !!seen.add(ref.lineId)).sort(ordered);
    const incomplete = fields.get('exists') !== true || !sceneId || !position || !generation || refs.length === 0 || refs.length > limits.selection;
    const scene = source?.snapshots.get(sceneId);
    let candidate = reviews.get(reviewId);
    if (reviewValid(candidate) && candidate.get('shotId') === id && candidate.get('anchorGeneration') !== generation) {
      // A concurrent review of the old generation cannot acknowledge a relink.
      reviewId = latestReview.get(key([id, generation])) ?? '';
      candidate = reviews.get(reviewId);
    }
    const review = reviewValid(candidate) && candidate.get('shotId') === id &&
      candidate.get('anchorGeneration') === generation ? candidate : undefined;
    const saved = review && sceneSnapshot(review);
    const flags = new Set<string>();
    if (incomplete) flags.add('anchor-incomplete');
    if (!review) flags.add('unreviewed');
    if (source && review) {
      if (review.get('scene.present') === true) sceneChanges(saved, scene).forEach(flag => flags.add(flag));
      else if (scene) flags.add('restored');
    }
    let unresolved = false;
    const changedLines: { id: string; before: string | null; after: string | null }[] = [];
    if (source) for (const ref of refs) {
      const current = source.printable.get(ref.lineId);
      const prefix = 'line/' + ref.id;
      if (!current || current.sceneId !== sceneId) unresolved = true;
      if (!review) continue;
      const present = review.get(prefix + '/present');
      if (present === undefined) flags.add('anchor-incomplete');
      if ((present === true && (!current || current.hash !== review.get(prefix + '/hash') ||
          current.order !== review.get(prefix + '/order') || current.sceneId !== review.get(prefix + '/sceneId'))) ||
          (present === false && current)) {
        changedLines.push({ id: ref.id, before: str(review, prefix + '/text') || null, after: current?.text ?? null });
      }
      if (!current && present === true) flags.add('line-deleted');
      if (current && present === false) flags.add('line-restored');
      if (current && present === true) {
        if (current.hash !== review.get(prefix + '/hash')) flags.add('line-edited');
        if (current.order !== review.get(prefix + '/order') || current.sceneId !== review.get(prefix + '/sceneId')) flags.add('line-moved');
      }
    }
    const deleted = fields.get('deleted') === true;
    const notes = readText(doc, 'shotNotes', docId, id);
    warnings += Number(notes.invalid);
    return {
      id, sceneId, generation, position, deleted, incomplete, refs, reviewId, saved, scene,
      flags: [...flags], changedLines, unresolved, active: !!scene && !scene.omitted && !deleted && !incomplete && !unresolved,
      label: '', title: str(fields, 'title'), notes: notes.value,
      size: str(fields, 'size') || 'unspecified', angle: str(fields, 'angle') || 'unspecified',
      movement: str(fields, 'movement') || 'unspecified', lensMm: number(fields, 'lensMm'),
      equipment: equipment.map(field => str(fields, field)), estimatedMinutes: number(fields, 'estimatedMinutes'),
      images: (attachments.get(id) ?? []).sort(ordered),
    };
  });
  shots.sort((a, b) => (sceneIds.get(a.sceneId) ?? Infinity) - (sceneIds.get(b.sceneId) ?? Infinity) ||
    compare(a.sceneId, b.sceneId) || ordered(a, b));
  const ordinals = new Map<string, number>();
  for (const shot of shots) {
    if (shot.deleted || shot.incomplete) continue;
    const ordinal = (ordinals.get(shot.sceneId) ?? 0) + 1;
    ordinals.set(shot.sceneId, ordinal);
    shot.label = (shot.scene?.number || shot.saved?.number || '?') + '-' + ordinal;
  }
  const visibleImages = new Set(shots.flatMap(shot => shot.images.map(image => image.id)));
  const recoveryText = imageDescriptions.filter(entry => !visibleImages.has(entry.id))
    .sort((a, b) => compare(a.root, b.root));
  return { shots, recoveryText, active: shots.filter(shot => shot.active), recovery: shots.filter(shot => !shot.active), warnings, oversizedText, operations };
}
export type Shot = ReturnType<typeof projectShots>['shots'][number];

function reviewWrites(shotId: string, sceneId: string, generation: string, refs: Shot['refs'], source: ShotSources, saved?: SceneSnapshot) {
  const id = crypto.randomUUID();
  const current = source.snapshots.get(sceneId);
  const scene = current ?? saved;
  const writes: FieldWrite[] = [['shotFields', shotId, 'reviewId', id]];
  const set = (field: string, value: Scalar) => writes.push(['productionReviews', id, field, value]);
  set('exists', true);
  set('complete', true);
  set('shotId', shotId);
  set('anchorGeneration', generation);
  set('scene.present', !!current);
  set('scene.number', (scene?.number ?? '').slice(0, 120));
  set('scene.heading', (scene?.heading ?? '').slice(0, 20_000));
  set('scene.hash', scene?.hash ?? '');
  set('scene.omitted', !!scene?.omitted);
  for (const { id, lineId } of refs) {
    const line = source.printable.get(lineId);
    const prefix = 'line/' + id + '/';
    set(prefix + 'present', !!line);
    if (line) {
      set(prefix + 'sceneId', line.sceneId);
      set(prefix + 'type', line.type);
      set(prefix + 'hash', line.hash);
      set(prefix + 'order', line.order);
      set(prefix + 'text', line.text.slice(0, 2000));
    }
  }
  return writes;
}

export function anchorShot(doc: Doc, docId: string, source: ShotSources, ids: readonly string[], locked: (id: string) => boolean,
  action: { title: string; fields?: Partial<Record<keyof typeof presets, string>> } | { shotId: string }, origin?: unknown) {
  const { sceneId, lineIds } = shotSelection(source, ids, locked);
  const { data } = readRegisters(doc, docId);
  const shots = projectShots(doc, docId, source).shots;
  const existing = 'shotId' in action ? shots.find(shot => shot.id === action.shotId && !shot.deleted) : undefined;
  if ('shotId' in action && !existing) throw new Error('This shot is unavailable.');
  if (!existing && data.get('shotFields')!.size >= limits.shots) throw new Error('This script has reached its shot limit.');
  if (data.get('shotRefFields')!.size + lineIds.length > limits.refs) throw new Error('This script has reached its line reference limit.');
  const id = existing?.id ?? crypto.randomUUID();
  const generation = crypto.randomUUID();
  const writes: FieldWrite[] = [
    ['shotFields', id, 'sourceSceneId', sceneId], ['shotFields', id, 'anchorGeneration', generation],
  ];
  if (existing?.incomplete) {
    writes.push(['shotFields', id, 'exists', true], ['shotFields', id, 'deleted', false]);
  }
  if (!existing || existing.sceneId !== sceneId || !existing.position) {
    const last = shots.filter(shot => shot.sceneId === sceneId && !shot.deleted).at(-1);
    writes.push(['shotFields', id, 'position', positionBetween(last?.position || null, null)]);
  }
  if ('title' in action) {
    writes.push(['shotFields', id, 'exists', true], ['shotFields', id, 'title', action.title]);
    for (const field of Object.keys(presets) as (keyof typeof presets)[]) {
      const value = action.fields?.[field];
      if (value !== undefined) writes.push(['shotFields', id, field, value]);
    }
  }
  let previous: string | null = null;
  const refs = lineIds.map(lineId => {
    const ref = { id: crypto.randomUUID(), lineId, position: positionBetween(previous, null) };
    previous = ref.position;
    writes.push(['shotRefFields', ref.id, 'exists', true], ['shotRefFields', ref.id, 'shotId', id],
      ['shotRefFields', ref.id, 'generation', generation], ['shotRefFields', ref.id, 'lineId', lineId],
      ['shotRefFields', ref.id, 'position', ref.position]);
    return ref;
  });
  writeFields(doc, docId, [...writes, ...reviewWrites(id, sceneId, generation, refs, source)], origin);
  return id;
}

export function reviewShot(doc: Doc, docId: string, shot: Shot, displayedSources: ShotSources, origin?: unknown) {
  if (shot.incomplete || shot.deleted) throw new Error('Restore or relink this shot before reviewing it.');
  writeFields(doc, docId, reviewWrites(shot.id, shot.sceneId, shot.generation, shot.refs, displayedSources, shot.saved), origin);
}

export function summarizeShots(shots: readonly Shot[]) {
  return shots.reduce((total, shot) => ({
    minutes: total.minutes + (shot.estimatedMinutes ?? 0),
    unknown: total.unknown + Number(shot.estimatedMinutes === null),
  }), { minutes: 0, unknown: 0 });
}

const shotImageShareFields = publicFields({ assetId: 'attached reference images', alt: 'image descriptions' });
const shotRowShareFields = publicFields({
  title: 'shot titles', sceneNumber: 'scene headings and numbers', sceneHeading: 'scene headings and numbers',
  label: 'active shot labels', size: 'framing', angle: 'framing', movement: 'framing', lensMm: 'lens settings',
  equipment: 'equipment', estimatedMinutes: 'time estimates', notes: 'shot notes', needsReview: 'review status',
  images: shotImageShareFields,
});
export const shotShareFields = publicFields({ title: 'the script title', minutes: 'time estimates', unknown: '', shots: shotRowShareFields });

export function publicShots(shots: readonly Shot[], title: string) {
  const active = shots.filter(shot => shot.active);
  return shotShareFields.pick({
    title, ...summarizeShots(active),
    shots: active.map(shot => shotRowShareFields.pick({
      title: shot.title, sceneNumber: shot.scene!.number, sceneHeading: shot.scene!.heading,
      label: shot.label, size: shot.size, angle: shot.angle, movement: shot.movement,
      lensMm: shot.lensMm, equipment: shot.equipment, estimatedMinutes: shot.estimatedMinutes,
      notes: shot.notes, needsReview: shot.flags.length > 0,
      images: shot.images.map(image => shotImageShareFields.pick(image)),
    })),
  });
}
export function shotsCsv(shots: readonly Shot[], title: string) {
  const headers = ['Stable ID', 'Script', 'Scene number', 'Scene heading', 'Shot', 'Title', 'Size', 'Angle', 'Movement',
    'Lens mm', 'Camera', 'Support', 'Lighting', 'Other equipment', 'Estimated minutes', 'Notes', 'Review status', 'Reference images'];
  const rows = shots.map(s => [
    s.id, title, s.scene?.number ?? s.saved?.number, s.scene?.heading ?? s.saved?.heading, s.label, s.title,
    s.size, s.angle, s.movement, s.lensMm, ...s.equipment, s.estimatedMinutes, s.notes,
    [...s.flags, ...(!s.active ? ['Recovery'] : [])].join(', ') || 'Reviewed', s.images.length,
  ]);
  return [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
