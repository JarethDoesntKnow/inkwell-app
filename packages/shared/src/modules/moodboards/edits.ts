import type { Doc } from 'yjs';
import {
  canonicalJson, compareBytewise, productionLimits, registerHeads, tupleKey, writeOperations,
  type FieldVersion, type RegisterWrite, type Replica,
} from '@inkwell/shared/kernel';
import type { SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import { jitteredPositionBetween } from '../../production/positions.js';
import { compareMoodOrder, projectMoodBoards, type MoodBoard } from './projection.js';
import { maxBoardCards, moodSchema, moodText, readMoodRegisters, type MoodMap, type MoodPlacement, type MoodTarget } from './schema.js';

type OrderedMap = 'mbBoards' | 'mbCards';

function placements(doc: Doc, map: OrderedMap, id: string, parentId: string | null, before?: string): RegisterWrite[] {
  const siblings: { id: string; placement: MoodPlacement }[] = [];
  const occupied = new Set<string>();
  for (const [entity, fields] of readMoodRegisters(doc).maps.get(map)!) {
    const versions = fields.get('placement') ?? [];
    for (const { v } of versions) occupied.add((v as MoodPlacement).rank);
    const placement = versions[0]?.v as MoodPlacement | undefined;
    if (entity !== id && placement?.parentId === parentId && fields.get('exists')?.[0]?.v === true) {
      siblings.push({ id: entity, placement });
    }
  }
  siblings.sort((a, b) => compareBytewise(a.placement.rank, b.placement.rank) || compareBytewise(a.id, b.id));
  const index = before === undefined ? siblings.length : siblings.findIndex(item => item.id === before);
  if (index < 0) throw new Error('The destination has moved.');
  let left = index, right = index;
  const tied = siblings[index]?.placement.rank;
  if (tied !== undefined && siblings[index - 1]?.placement.rank === tied) {
    while (siblings[left - 1]?.placement.rank === tied) left--;
    while (siblings[right]?.placement.rank === tied) right++;
  }
  const group = siblings.slice(left, right).map(item => item.id);
  group.splice(index - left, 0, id);
  let rank = siblings[left - 1]?.placement.rank ?? null;
  return group.map(entity => {
    rank = jitteredPositionBetween(rank, siblings[right]?.placement.rank ?? null, occupied);
    occupied.add(rank);
    return [map, entity, 'placement', { parentId, rank }];
  });
}

export function editMoodBoards(doc: Doc, replica: Replica, writes: readonly RegisterWrite[], origin?: unknown) {
  writeOperations(doc, moodSchema, replica, writes, origin, () => true);
}

export function updateMoodFields(doc: Doc, replica: Replica, map: MoodMap, id: string, values: Record<string, unknown>, origin?: unknown) {
  editMoodBoards(doc, replica, Object.entries(values).map(([key, value]) => [map, id, key, value]), origin);
}

export function createMoodBoard(doc: Doc, replica: Replica, name: string, origin?: unknown, id = String(crypto.randomUUID())) {
  editMoodBoards(doc, replica, [['mbBoards', id, 'exists', true], ['mbBoards', id, 'name', name],
    ...placements(doc, 'mbBoards', id, null)], origin);
  return id;
}

export function addMoodCard(doc: Doc, replica: Replica, boardId: string, kind: 'image' | 'section',
  title: string, origin?: unknown, id = String(crypto.randomUUID())) {
  const board = projectMoodBoards(doc).byBoard.get(boardId);
  if (!board?.exists) throw new Error('Choose an existing mood board.');
  if (board.cards.length >= maxBoardCards) throw new Error('This board already has 2,000 cards.');
  editMoodBoards(doc, replica, [
    ['mbCards', id, 'exists', true], ['mbCards', id, 'boardId', boardId], ['mbCards', id, 'kind', kind],
    ['mbCards', id, 'title', title], ['mbCards', id, 'assetId', null], ...placements(doc, 'mbCards', id, boardId),
  ], origin);
  return id;
}

export function restoreMoodCard(doc: Doc, replica: Replica, id: string, boardId: string, parentId: string, origin?: unknown) {
  const { byCard, byBoard, orphans } = projectMoodBoards(doc);
  const card = byCard.get(id);
  const board = byBoard.get(boardId);
  if (!card?.recovery || (!card.exists && !orphans.includes(card))) throw new Error('This card no longer needs recovery.');
  if (!board?.exists) throw new Error('Choose an existing mood board.');
  if (board.cards.length >= maxBoardCards && !board.cards.includes(card)) throw new Error('This board already has 2,000 cards.');
  const kind = card.kind ?? 'image';
  if (parentId !== boardId) {
    const section = byCard.get(parentId);
    if (kind !== 'image' || !section?.exists || section.recovery || section.kind !== 'section' || section.boardId !== boardId) {
      throw new Error('Choose a section in the destination board.');
    }
  }
  const writes: RegisterWrite[] = [
    ['mbCards', id, 'boardId', boardId], ...placements(doc, 'mbCards', id, parentId),
  ];
  if (!card.exists) writes.push(['mbCards', id, 'exists', true]);
  if (!card.kind) writes.push(['mbCards', id, 'kind', kind]);
  editMoodBoards(doc, replica, writes, origin);
}

export function moveMoodCard(doc: Doc, replica: Replica, id: string, parentId: string, before?: string, origin?: unknown) {
  if (id === before) return;
  const { byCard, byBoard } = projectMoodBoards(doc);
  const card = byCard.get(id);
  if (!card?.exists || !card.boardId || !byBoard.get(card.boardId)?.exists) throw new Error('Choose an existing card.');
  if (parentId !== card.boardId) {
    const section = byCard.get(parentId);
    if (card.kind !== 'image' || section?.kind !== 'section' || section.recovery || !section.exists || section.boardId !== card.boardId) {
      throw new Error('Choose a section in this board.');
    }
  }
  editMoodBoards(doc, replica, placements(doc, 'mbCards', id, parentId, before), origin);
}

export function moveMoodBoard(doc: Doc, replica: Replica, id: string, before?: string, origin?: unknown) {
  if (id !== before && projectMoodBoards(doc).byBoard.get(id)?.exists) {
    editMoodBoards(doc, replica, placements(doc, 'mbBoards', id, null, before), origin);
  }
}

const headOpIds = (versions: readonly FieldVersion[] | undefined) =>
  registerHeads(versions ?? []).map(version => version.operationId);

export function moodOrderBasis(doc: Doc, map: OrderedMap, parentId: string | null) {
  const { byBoard, byCard } = projectMoodBoards(doc);
  const rows = [...(map === 'mbBoards' ? byBoard.values() : byCard.values())]
    .filter(row => row.exists && row.placement?.parentId === parentId).sort(compareMoodOrder);
  return canonicalJson(rows.map(row => [
    row.id,
    row.placement!.rank,
    headOpIds(row.fields.get('placement')),
    headOpIds(row.fields.get('exists')),
  ]));
}

export function repairMoodOrder(doc: Doc, replica: Replica, map: OrderedMap, parentId: string | null, basis: string, origin?: unknown) {
  const { byBoard, byCard } = projectMoodBoards(doc);
  const rows = [...(map === 'mbBoards' ? byBoard.values() : byCard.values())]
    .filter(row => row.exists && row.placement?.parentId === parentId).sort(compareMoodOrder);
  if (basis !== moodOrderBasis(doc, map, parentId)) throw new Error('Order changed. Review it and try again.');
  const occupied = new Set<string>();
  for (const fields of readMoodRegisters(doc).maps.get(map)!.values()) {
    for (const version of fields.get('placement') ?? []) occupied.add((version.v as MoodPlacement).rank);
  }
  let rank: string | null = null;
  editMoodBoards(doc, replica, rows.map(row => {
    rank = jitteredPositionBetween(rank, null, occupied);
    occupied.add(rank);
    return [map, row.id, 'placement', { parentId, rank }];
  }), origin);
}

const releaseCardFields = [
  'exists', 'boardId', 'placement', 'kind', 'title', 'assetId', 'alt', 'decorative', 'attribution', 'sourceUrl', 'crop',
] as const;

/** Operation-ID-bound version for a board release preview and rights confirmation (detects A->B->A edits). */
export function moodBoardReleaseVersion(board: MoodBoard, selected: ReadonlySet<string>, targets: boolean) {
  const cards = board.cards
    .filter(card => card.kind && selected.has(card.id))
    .map(card => [
      card.id,
      card.caption,
      card.captionVersion ?? [],
      releaseCardFields.map(key => headOpIds(card.fields.get(key))),
    ]);
  const links = targets
    ? board.links.map(link => [
      link.id,
      link.label,
      headOpIds(link.fields.get('exists')),
      headOpIds(link.fields.get('labelSnapshot')),
      headOpIds(link.fields.get('target')),
      headOpIds(link.fields.get('boardId')),
    ])
    : [];
  return canonicalJson([
    board.id,
    headOpIds(board.fields.get('exists')),
    headOpIds(board.fields.get('name')),
    headOpIds(board.fields.get('placement')),
    targets,
    cards,
    links,
  ]);
}

export function addMoodLink(doc: Doc, replica: Replica, boardId: string, target: MoodTarget, label: string,
  review: SceneSnapshot | null = null, origin?: unknown, id = String(crypto.randomUUID())) {
  if (!projectMoodBoards(doc).byBoard.get(boardId)?.exists) throw new Error('Choose an existing mood board.');
  updateMoodFields(doc, replica, 'mbLinks', id, { exists: true, boardId, target, labelSnapshot: label,
    review: target.kind === 'scene' ? review : null }, origin);
  return id;
}

export function moodUploadBasis(doc: Doc, id: string) {
  const fields = readMoodRegisters(doc).maps.get('mbCards')!.get(id);
  return tupleKey(['exists', 'kind', 'assetId'].flatMap(field =>
    registerHeads(fields?.get(field) ?? []).map(version => version.operationId)));
}

export function finishMoodUpload(doc: Doc, replica: Replica, id: string, basis: string, assetId: string, origin?: unknown, chosenAt?: number) {
  const fields = readMoodRegisters(doc).maps.get('mbCards')!.get(id);
  if (fields?.get('exists')?.[0]?.v !== true || fields.get('kind')?.[0]?.v !== 'image') return false;
  // The persisted basis records which versions the picker could see, even if
  // another editor's upload arrives before this one can finish.
  let observed: Set<string>;
  try {
    const ids: unknown = JSON.parse(basis);
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) return false;
    observed = new Set(ids);
  } catch { return false; }
  const identity = ['exists', 'kind'].flatMap(field => headOpIds(fields.get(field)));
  if (identity.some(id => !observed.has(id))) return false;

  const assets = fields.get('assetId') ?? [];
  if (registerHeads(assets).some(version =>
    !version.conditional && version.writer === replica.writer && !observed.has(version.operationId))) return false;
  writeOperations(doc, moodSchema, replica, [['mbCards', id, 'assetId', assetId]], origin, () => true,
    () => () => assets.filter(version => observed.has(version.operationId)), true, chosenAt);
  return true;
}

export function editMoodText(doc: Doc, id: string, field: 'description' | 'caption', start: number,
  remove: number, insert: string, origin?: unknown) {
  const text = doc.getText(moodText(id, field));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(remove) || start < 0 || remove < 0 || start + remove > text.length ||
    (insert.length > remove && text.length - remove + insert.length > productionLimits.localNote)) {
    throw new Error('The text has changed or reached its editing limit.');
  }
  doc.transact(() => {
    if (remove) text.delete(start, remove);
    if (insert) text.insert(start, insert);
  }, origin);
}
