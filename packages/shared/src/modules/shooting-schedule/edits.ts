import type { Doc } from 'yjs';
import { compareBytewise as compare, resolveLocalTime, writeOperations, type Replica, type RegisterWrite } from '@inkwell/shared/kernel';
import { jitteredPositionBetween } from '../../production/positions.js';
import { field, isSnapshot, readScheduleRegisters, scheduleSchema, type BannerKind, type Placement, type ScheduleMap } from './schema.js';
import { sceneRefKey, type ScheduleBoard, type ScheduleScene } from './projection.js';

export function editSchedule(doc: Doc, replica: Replica, writes: readonly RegisterWrite[], origin?: unknown) {
  writeOperations(doc, scheduleSchema, replica, writes, origin, (map, field) => map === 'scStrips' && field === 'review');
}

const fields = (map: ScheduleMap, id: string, values: Record<string, unknown>): RegisterWrite[] =>
  Object.entries(values).map(([name, value]) => [map, id, name, value]);

function place(doc: Doc, map: 'scSchedules' | 'scDays' | 'scStrips', scope: string | null, parentId: string | null,
  ids: readonly string[], beforeId?: string): RegisterWrite[] {
  const index = readScheduleRegisters(doc).maps.get(map)!;
  const moving = new Set(ids);
  const occupied = new Set<string>();
  const siblings: { id: string; rank: string }[] = [];
  for (const [id, record] of index) {
    for (const version of record.get('placement') ?? []) occupied.add((version.v as Placement).rank);
    if (moving.has(id) || field(index, id, 'exists') !== true) continue;
    if (scope !== null && field(index, id, 'scheduleId') !== scope) continue;
    const p = field<Placement>(index, id, 'placement');
    if (p?.parentId === parentId) siblings.push({ id, rank: p.rank });
  }
  siblings.sort((a, b) => compare(a.rank, b.rank) || compare(a.id, b.id));
  let at = beforeId ? siblings.findIndex(s => s.id === beforeId) : siblings.length;
  if (at < 0) throw new Error('That insertion point has moved.');
  let end = at;
  const shared = siblings[at]?.rank;
  if (shared && siblings[at - 1]?.rank === shared) {
    while (siblings[at - 1]?.rank === shared) at--;
    while (siblings[end]?.rank === shared) end++;
  }
  const order = siblings.slice(at, end).map(s => s.id);
  const insertion = beforeId ? siblings.findIndex(s => s.id === beforeId) - at : 0;
  order.splice(insertion, 0, ...ids);
  let left = siblings[at - 1]?.rank ?? null;
  const right = siblings[end]?.rank ?? null;
  return order.map(id => {
    left = jitteredPositionBetween(left, right, occupied);
    occupied.add(left);
    return [map, id, 'placement', { parentId, rank: left }];
  });
}

export function createSchedule(doc: Doc, replica: Replica, name: string, docIds: readonly string[], origin?: unknown, id: string = crypto.randomUUID()) {
  editSchedule(doc, replica, [
    ...fields('scSchedules', id, { exists: true, name }),
    ...place(doc, 'scSchedules', null, null, [id]),
    ...[...new Set(docIds)].flatMap(docId => fields('scScheduleScripts', crypto.randomUUID(), { exists: true, scheduleId: id, docId })),
  ], origin);
  return id;
}

export function setScheduleScripts(doc: Doc, replica: Replica, scheduleId: string, docIds: readonly string[], origin?: unknown) {
  const links = readScheduleRegisters(doc).maps.get('scScheduleScripts')!;
  const wanted = new Set(docIds);
  const present = new Set<string>();
  const writes: RegisterWrite[] = [];
  for (const id of links.keys()) {
    if (field(links, id, 'scheduleId') !== scheduleId || field(links, id, 'exists') !== true) continue;
    const docId = field<string>(links, id, 'docId');
    if (!docId) continue;
    if (!wanted.has(docId)) writes.push(['scScheduleScripts', id, 'exists', false]);
    else present.add(docId);
  }
  for (const docId of wanted) if (!present.has(docId)) {
    writes.push(...fields('scScheduleScripts', crypto.randomUUID(), { exists: true, scheduleId, docId }));
  }
  editSchedule(doc, replica, writes, origin);
}

export function createShootDay(doc: Doc, replica: Replica, scheduleId: string, label: string, timezone: string, origin?: unknown, details: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  editSchedule(doc, replica, [
    ...fields('scDays', id, { exists: true, scheduleId, label, timezone, date: null, unit: '', generalCall: null, primaryLocationId: null, ...details }),
    ...place(doc, 'scDays', scheduleId, scheduleId, [id]),
  ], origin);
  return id;
}

export function moveShootDay(doc: Doc, replica: Replica, board: ScheduleBoard, dayId: string, beforeId?: string, origin?: unknown) {
  if (!board.days.some(day => day.id === dayId && day.live) || dayId === beforeId) return;
  editSchedule(doc, replica, place(doc, 'scDays', board.id, board.id, [dayId], beforeId), origin);
}

function checkDay(board: ScheduleBoard, dayId: string | null) {
  if (dayId !== null && !board.days.some(day => day.id === dayId && day.live)) throw new Error('Shoot day is unavailable.');
}

export function addScheduleScene(doc: Doc, replica: Replica, board: ScheduleBoard, scene: ScheduleScene, dayId: string,
  options: { label: string; eighths: number } | null, origin?: unknown, beforeId?: string) {
  checkDay(board, dayId);
  if (!board.docs.has(scene.ref.docId) || scene.snapshot.omitted || !isSnapshot(scene.snapshot)) throw new Error('Scene is unavailable for scheduling.');
  if (options && !options.label.trim()) throw new Error('Enter a shooting segment label.');
  if (!options && board.strips.some(row => row.kind === 'scene' && row.status !== 'deleted' && row.status !== 'incomplete' && row.ref &&
      !row.segmentLabel && sceneRefKey(row.ref) === sceneRefKey(scene.ref))) throw new Error('This scene already has a strip.');
  const id = crypto.randomUUID();
  editSchedule(doc, replica, [
    ...fields('scStrips', id, {
      exists: true, scheduleId: board.id, kind: 'scene', sceneRef: scene.ref, review: scene.snapshot,
      segmentLabel: options?.label ?? '', pageEighthsOverride: options?.eighths ?? null, label: scene.snapshot.heading,
    }),
    ...place(doc, 'scStrips', board.id, dayId, [id], beforeId),
  ], origin);
  return id;
}

export function addScheduleBanner(doc: Doc, replica: Replica, board: ScheduleBoard, dayId: string, kind: BannerKind, label: string, origin?: unknown) {
  checkDay(board, dayId);
  const id = crypto.randomUUID();
  editSchedule(doc, replica, [
    ...fields('scStrips', id, { exists: true, scheduleId: board.id, kind: 'banner', bannerKind: kind, label }),
    ...place(doc, 'scStrips', board.id, dayId, [id]),
  ], origin);
  return id;
}

export function moveScheduleStrips(doc: Doc, replica: Replica, board: ScheduleBoard, stripIds: readonly string[],
  parentId: string | null, beforeId?: string, origin?: unknown) {
  checkDay(board, parentId);
  const ids = [...new Set(stripIds)];
  if (!ids.length || ids.includes(beforeId ?? '')) return;
  const available = new Set(board.strips.filter(row => row.status !== 'deleted' && row.status !== 'incomplete').map(row => row.id));
  if (ids.some(id => !available.has(id))) throw new Error('A selected strip is unavailable.');
  editSchedule(doc, replica, place(doc, 'scStrips', board.id, parentId, ids, beforeId), origin);
}

export function reviewScheduleStrips(doc: Doc, replica: Replica, board: ScheduleBoard, ids: readonly string[], origin?: unknown) {
  const selected = new Set(ids);
  editSchedule(doc, replica, board.strips.flatMap(row => selected.has(row.id) && row.scene && row.status !== 'deleted'
    ? [['scStrips', row.id, 'review', row.scene.snapshot] as const] : []), origin);
}

export function validateDayCall(day: { date: string | null; timezone: string; generalCall: import('@inkwell/shared/kernel').LocalTime | null }) {
  if (day.date && day.generalCall) {
    const result = resolveLocalTime(day.date, day.timezone, day.generalCall);
    if (result.error) throw new Error(result.error);
  }
}

export function currentDayOrder(doc: Doc, scheduleId: string, dayId: string) {
  const index = readScheduleRegisters(doc).maps.get('scStrips')!;
  return [...index.keys()].flatMap(id => {
    const placement = field<Placement>(index, id, 'placement');
    return field(index, id, 'exists') === true && field(index, id, 'scheduleId') === scheduleId && placement?.parentId === dayId
      ? [{ id, rank: placement.rank }] : [];
  }).sort((a, b) => compare(a.rank, b.rank) || compare(a.id, b.id));
}

export function respaceShootDay(doc: Doc, replica: Replica, scheduleId: string, dayId: string,
  preview: ReturnType<typeof currentDayOrder>, origin?: unknown) {
  const current = currentDayOrder(doc, scheduleId, dayId);
  if (current.length !== preview.length || current.some((row, i) => row.id !== preview[i].id || row.rank !== preview[i].rank)) {
    throw new Error('The strip order changed. Open the reorder preview again.');
  }
  const occupied = new Set<string>();
  for (const fields of readScheduleRegisters(doc).maps.get('scStrips')!.values()) {
    for (const version of fields.get('placement') ?? []) occupied.add((version.v as Placement).rank);
  }
  let before: string | null = null;
  const writes = current.map(({ id }): RegisterWrite => {
    const rank = jitteredPositionBetween(before, null, occupied);
    before = rank;
    return ['scStrips', id, 'placement', { parentId: dayId, rank }];
  });
  editSchedule(doc, replica, writes, origin);
}
