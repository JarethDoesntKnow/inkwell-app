import type { Doc } from 'yjs';
import {
  plainProductionText, recoverProductionText, canonicalName, cleanNamedRecords, compareBytewise as compare, resolveLocalTime, tupleKey,
  productionLimits, registerHasConflict, type CharacterEntry, type LocationEntry, type LocalTime, type ScriptDoc,
} from '@inkwell/shared/kernel';
import { isActiveScene, paginate, sceneList, type SceneInfo } from '@inkwell/shared/modules/pagination';
import {
  elementResolver, manualItemsOf, projectAliases, readSceneRecords, sceneChanges, sceneItems, sceneSnapshots,
  type SceneSnapshot, type SceneChangeKind,
} from '@inkwell/shared/modules/breakdown';
import { field, parseScheduleNote, readScheduleRegisters, scheduleNoteRoot, type BannerKind, type Placement, type SceneRef } from './schema.js';

export type ScheduleSource = { name: string; script?: ScriptDoc; gone?: boolean };
export type ScheduleCast = { key: string; name: string; characterId: string | null };
export type ScheduleScene = { ref: SceneRef; script: string; scene: SceneInfo; snapshot: SceneSnapshot; cast: ScheduleCast[]; eighths: number | null };
export type StripStatus = 'active' | 'unscheduled' | 'inactive' | 'unavailable' | 'orphan' | 'duplicate' | 'recovery' | 'incomplete' | 'deleted';

export type ScheduleStrip = {
  id: string; scheduleId?: string; kind?: 'scene' | 'banner'; placement?: Placement; ref: SceneRef | null;
  segmentLabel: string; label: string; bannerKind: BannerKind | null; review: SceneSnapshot | null;
  override: number | null; eighths: number | null; minutes: number | null; scene?: ScheduleScene;
  changes: (SceneChangeKind | 'Conflicting concurrent reviews')[]; status: StripStatus; notes: string; notesOverLimit: boolean; allocationExceeded: boolean;
};

export type ShootDay = {
  id: string; scheduleId?: string; placement?: Placement; label: string; date: string | null; timezone: string;
  unit: string; generalCall: LocalTime | null; callError?: string; location: LocationEntry | null; primaryLocationId: string | null; notes: string; notesOverLimit: boolean;
  strips: ScheduleStrip[]; live: boolean; totals: ReturnType<typeof summarizeDay>;
};

export const sceneRefKey = ({ docId, sceneId }: SceneRef) => tupleKey([docId, sceneId]);
const ordered = <T extends { id: string; placement?: Placement }>(a: T, b: T) =>
  compare(a.placement?.rank ?? '', b.placement?.rank ?? '') || compare(a.id, b.id);

function named<T extends CharacterEntry | LocationEntry>(project: Doc, key: string) {
  try { return Object.values(cleanNamedRecords<T>(Object.fromEntries(project.getMap(key)))); } catch { return []; }
}
export const scheduleLocations = (project: Doc) => named<LocationEntry>(project, 'locations');

export function sceneSources(project: Doc, sources: ReadonlyMap<string, ScheduleSource>) {
  const characters = new Map<string, Set<string>>();
  for (const character of named<CharacterEntry>(project, 'characters')) {
    const key = canonicalName(character.name);
    let ids = characters.get(key);
    if (!ids) characters.set(key, ids = new Set());
    ids.add(character.id);
  }
  let resolveCast = (item: { key: string; name: string; elementId?: string }): ScheduleCast =>
    ({ key: item.key, name: item.name, characterId: null });
  try {
    const resolver = elementResolver(project), aliases = projectAliases(project);
    resolveCast = item => {
      const record = item.elementId ? resolver.byId(item.elementId) : resolver.byName(item.key);
      const forward = item.elementId && !record ? null : aliases(item.key);
      const name = record?.name ?? forward?.name ?? item.name;
      const ids = characters.get(canonicalName(name));
      const characterId = ids?.size === 1 ? [...ids][0] : null;
      return { key: record?.id ?? (item.elementId || forward?.key || item.key), name, characterId };
    };
  } catch { /* Keep the original breakdown labels if project records are damaged. */ }

  const result = new Map<string, Map<string, ScheduleScene>>();
  for (const [docId, source] of sources) {
    if (!source.script || source.gone) continue;
    try {
      const script = source.script;
      const layout = paginate(script);
      const scenes = sceneList(script, layout, Math.ceil);
      const snapshots = sceneSnapshots(script, scenes);
      let manual: ReturnType<typeof manualItemsOf> | undefined;
      try { manual = manualItemsOf(readSceneRecords(project, docId)); } catch { /* Damaged manual breakdown. */ }
      const items = sceneItems(script, { manual });
      const byId = new Map<string, ScheduleScene>();
      for (const scene of scenes) {
        const snapshot = snapshots.get(scene.id)!;
        const cast = new Map<string, ScheduleCast>();
        for (const item of items.get(scene.id)?.cast ?? []) {
          const member = resolveCast(item);
          cast.set(member.key, member);
        }
        byId.set(scene.id, {
          ref: { docId, sceneId: scene.id }, script: source.name, scene, snapshot, cast: [...cast.values()],
          eighths: layout.linePage.has(scene.id) ? scene.eighths : null,
        });
      }
      result.set(docId, byId);
    } catch { /* Unknown source state must not be projected as deletion. */ }
  }
  return result;
}

export function summarizeDay(strips: readonly ScheduleStrip[]) {
  const cast = new Map<string, ScheduleCast & { stripIds: string[] }>();
  let scenes = 0, eighths = 0, missingPages = 0, minutes = 0, missingMinutes = 0;
  for (const strip of strips) {
    if (strip.status !== 'active') continue;
    if (strip.minutes === null) { if (strip.kind === 'scene') missingMinutes++; }
    else minutes += strip.minutes;
    if (strip.kind !== 'scene') continue;
    scenes++;
    if (strip.eighths === null) missingPages++;
    else eighths += strip.eighths;
    for (const member of strip.scene?.cast ?? []) {
      let item = cast.get(member.key);
      if (!item) cast.set(member.key, item = { ...member, stripIds: [] });
      item.stripIds.push(strip.id);
    }
  }
  return { scenes, eighths, missingPages, minutes, missingMinutes, cast: [...cast.values()] };
}

export function projectSchedule(project: Doc, sources: ReadonlyMap<string, ScheduleSource> = new Map()) {
  const regs = readScheduleRegisters(project);
  const records = <K extends keyof typeof import('./schema.js').scheduleSchema>(map: K) => regs.maps.get(map)!;
  const schedules = records('scSchedules'), links = records('scScheduleScripts'), days = records('scDays'), strips = records('scStrips');
  const knownSources = sceneSources(project, sources);
  const locations = new Map(scheduleLocations(project).map(location => [location.id, location]));
  const notes = new Map<string, string>();
  const oversizedNotes = new Set<string>();
  let invalid = regs.invalid;
  for (const root of project.share.keys()) {
    const id = parseScheduleNote(root);
    if (!id) continue;
    const text = plainProductionText(project, scheduleNoteRoot(id));
    if (text?.length) {
      notes.set(id, text.toString());
      if (text.length > productionLimits.localNote) oversizedNotes.add(id);
    }
    else if (!text) invalid++;
  }
  const bySchedule = new Map<string, Map<string, string>>();
  for (const id of [...links.keys()].sort(compare)) {
    const scheduleId = field<string>(links, id, 'scheduleId'), docId = field<string>(links, id, 'docId');
    if (!scheduleId || !docId || field<boolean>(links, id, 'exists') !== true) continue;
    let docs = bySchedule.get(scheduleId);
    if (!docs) bySchedule.set(scheduleId, docs = new Map());
    if (!docs.has(docId)) docs.set(docId, id);
  }
  const timeline: ShootDay[] = [];
  const daysById = new Map<string, ShootDay>();
  for (const id of days.keys()) {
    const scheduleId = field<string>(days, id, 'scheduleId'), placement = field<Placement>(days, id, 'placement');
    const label = field<string>(days, id, 'label'), zone = field<string>(days, id, 'timezone');
    const date = field<string | null>(days, id, 'date') ?? null;
    const generalCall = field<LocalTime | null>(days, id, 'generalCall') ?? null;
    const result = date && zone && generalCall ? resolveLocalTime(date, zone, generalCall) : null;
    const primaryLocationId = field<string>(days, id, 'primaryLocationId') ?? null;
    const row: ShootDay = {
      id, scheduleId, placement, label: label || 'Untitled day', date, timezone: zone ?? '',
      unit: field<string>(days, id, 'unit') ?? '', generalCall, callError: result?.error,
      primaryLocationId, location: locations.get(primaryLocationId ?? '') ?? null,
      notes: notes.get(id) ?? '', notesOverLimit: oversizedNotes.has(id), strips: [], totals: summarizeDay([]),
      live: !!scheduleId && field(schedules, scheduleId, 'exists') === true && placement?.parentId === scheduleId && label !== undefined && !!zone && field(days, id, 'exists') === true,
    };
    timeline.push(row);
    daysById.set(id, row);
  }

  const allStrips: ScheduleStrip[] = [];
  for (const id of new Set([...strips.keys(), ...[...notes.keys()].filter(id => !days.has(id))])) {
    const ref = field<SceneRef | null>(strips, id, 'sceneRef') ?? null;
    const scheduleId = field<string>(strips, id, 'scheduleId');
    const kind = field<ScheduleStrip['kind']>(strips, id, 'kind');
    const placement = field<Placement>(strips, id, 'placement');
    const review = field<SceneSnapshot | null>(strips, id, 'review') ?? null;
    const segmentLabel = field<string>(strips, id, 'segmentLabel') ?? '';
    const override = field<number | null>(strips, id, 'pageEighthsOverride') ?? null;
    const bannerKind = field<BannerKind | null>(strips, id, 'bannerKind') ?? null;
    const scene = ref ? knownSources.get(ref.docId)?.get(ref.sceneId) : undefined;
    const known = ref && (knownSources.has(ref.docId) || sources.get(ref.docId)?.gone);
    const parent = placement?.parentId ? daysById.get(placement.parentId) : undefined;
    let status: StripStatus;
    if (field(strips, id, 'exists') === false) status = 'deleted';
    else if (field(strips, id, 'exists') !== true || !scheduleId || !placement || !kind ||
      (kind === 'scene' && (!ref || (!!segmentLabel && override === null))) || (kind === 'banner' && !bannerKind)) status = 'incomplete';
    else if (placement.parentId !== null && (!parent?.live || parent.scheduleId !== scheduleId)) status = 'recovery';
    else if (kind === 'scene' && ref && !bySchedule.get(scheduleId)?.has(ref.docId)) status = 'recovery';
    else if (kind === 'scene' && !scene) status = known ? 'orphan' : 'unavailable';
    else if (kind === 'scene' && scene && !isActiveScene(scene.scene)) status = 'inactive';
    else status = placement.parentId === null ? 'unscheduled' : 'active';
    const changes: ScheduleStrip['changes'] = known && kind === 'scene' ? sceneChanges(review, scene?.snapshot) : [];
    if (kind === 'scene' && registerHasConflict(strips.get(id)?.get('review'))) changes.push('Conflicting concurrent reviews');
    allStrips.push({
      id, scheduleId, placement, kind, ref, scene, review, segmentLabel, override, bannerKind, status,
      label: field<string>(strips, id, 'label') ?? '', notes: notes.get(id) ?? '', notesOverLimit: oversizedNotes.has(id),
      eighths: override ?? scene?.eighths ?? null, minutes: field<number | null>(strips, id, 'estimateMinutes') ?? null,
      changes, allocationExceeded: false,
    });
  }
  const groups = new Map<string, ScheduleStrip[]>();
  for (const row of allStrips) {
    if (!row.ref || !row.scheduleId || row.kind !== 'scene' || row.status === 'deleted' || row.status === 'incomplete') continue;
    const key = tupleKey([row.scheduleId, row.ref.docId, row.ref.sceneId]);
    let group = groups.get(key);
    if (!group) groups.set(key, group = []);
    group.push(row);
  }
  for (const group of groups.values()) {
    const ordinary = group.filter(row => !row.segmentLabel).sort((a, b) =>
      compare(field<string>(strips, a.id, 'duplicateOrder') ?? a.id, field<string>(strips, b.id, 'duplicateOrder') ?? b.id)
      || compare(a.id, b.id));
    for (const row of ordinary.slice(1)) row.status = 'duplicate';
    const allocations = group.filter(row => row.status === 'active');
    const total = allocations.reduce((n, row) => n + (row.eighths ?? 0), 0);
    const pages = group[0].scene?.eighths;
    if (pages != null && allocations.some(row => !!row.segmentLabel) && total > pages) {
      for (const row of allocations) row.allocationExceeded = true;
    }
  }
  allStrips.sort(ordered);
  const stripsBySchedule = new Map<string, ScheduleStrip[]>();
  for (const row of allStrips) {
    if (!row.scheduleId) continue;
    let rows = stripsBySchedule.get(row.scheduleId);
    if (!rows) stripsBySchedule.set(row.scheduleId, rows = []);
    rows.push(row);
    const day = row.placement?.parentId ? daysById.get(row.placement.parentId) : undefined;
    if (day?.live && day.scheduleId === row.scheduleId && !['deleted', 'incomplete', 'duplicate', 'recovery'].includes(row.status)) day.strips.push(row);
  }
  const daysBySchedule = new Map<string, ShootDay[]>();
  for (const row of timeline.sort(ordered)) {
    row.totals = summarizeDay(row.strips);
    if (!row.scheduleId) continue;
    let members = daysBySchedule.get(row.scheduleId);
    if (!members) daysBySchedule.set(row.scheduleId, members = []);
    members.push(row);
  }
  const boards = [...schedules.keys()].flatMap(id => {
    const name = field<string>(schedules, id, 'name'), placement = field<Placement>(schedules, id, 'placement');
    if (name === undefined || !placement || field(schedules, id, 'exists') !== true) return [];
    const docs = bySchedule.get(id) ?? new Map<string, string>();
    const rows = stripsBySchedule.get(id) ?? [];
    const distinct = new Map<string, number | null>();
    for (const row of rows) if (row.status === 'active' && row.scene) {
      distinct.set(sceneRefKey(row.scene.ref), row.scene.eighths);
    }
    const distinctPages = { eighths: 0, unavailable: 0 };
    for (const value of distinct.values()) {
      if (value === null) distinctPages.unavailable++;
      else distinctPages.eighths += value;
    }
    const scheduled = new Set(rows.filter(row => row.ref && row.status !== 'deleted' && row.status !== 'incomplete').map(row => sceneRefKey(row.ref!)));
    const available = [...docs.keys()].sort(compare).flatMap(docId => [...knownSources.get(docId)?.values() ?? []]);
    return [{
      id, name, placement, docs, distinctPages, days: daysBySchedule.get(id) ?? [], strips: rows,
      available, unscheduled: available.filter(scene => isActiveScene(scene.scene) && !scheduled.has(sceneRefKey(scene.ref))),
    }];
  }).sort(ordered);
  const visibleNotes = new Set(boards.flatMap(board => [...board.days, ...board.strips].map(row => row.id)));
  const recoveryText = recoverProductionText(project, root => {
    const id = parseScheduleNote(root);
    return !!id && !visibleNotes.has(id);
  });
  return { recoveryText, boards, days: timeline, strips: allStrips, invalid, blocked: regs.blocked, registers: regs.maps };
}
export type ScheduleProjection = ReturnType<typeof projectSchedule>;
export type ScheduleBoard = ScheduleProjection['boards'][number];
