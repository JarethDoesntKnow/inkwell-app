import type { Doc } from 'yjs';
import { cleanNamedRecords, compareBytewise, writeOperations, type CharacterEntry, type Replica, type RegisterWrite } from '@inkwell/shared/kernel';
import type { ShootDay } from '@inkwell/shared/modules/shooting-schedule';
import { jitteredPositionBetween } from '../../production/positions.js';
import { acceptanceConflictWarning, acceptedField, acceptedFields, callSheetSchema, field, readCallSheetRegisters, type CallSheetMap, type Placement, type RowMap } from './schema.js';
import { castIdentity, canonicalJson, comparableCast, daySource, sourceIsCurrent, rowDefaults, sourceWarnings, type CallSheet } from './projection.js';

const fields = (map: CallSheetMap, id: string, values: Record<string, unknown>): RegisterWrite[] =>
  Object.entries(values).map(([key, value]) => [map, id, key, value]);

export function editCallSheet(doc: Doc, replica: Replica, writes: readonly RegisterWrite[], origin?: unknown) {
  writeOperations(doc, callSheetSchema, replica, writes, origin, (map, field) => !!acceptedField(map, field));
}

function rowWriter(doc: Doc, sheetId: string, map: RowMap) {
  const index = readCallSheetRegisters(doc).maps.get(map)!;
  const occupied = new Set<string>();
  const siblings: { id: string; rank: string }[] = [];
  for (const [id, record] of index) {
    for (const version of record.get('placement') ?? []) occupied.add((version.v as Placement).rank);
    const p = field<Placement>(index, id, 'placement');
    if (p?.parentId === sheetId && field(index, id, 'sheetId') === sheetId && field(index, id, 'exists') === true) siblings.push({ id, rank: p.rank });
  }
  siblings.sort((a, b) => compareBytewise(a.rank, b.rank) || compareBytewise(a.id, b.id));
  const place = (id: string, beforeId?: string) => {
    const ordered = siblings.filter(row => row.id !== id);
    let i = beforeId === undefined ? ordered.length : ordered.findIndex(row => row.id === beforeId);
    if (i < 0) throw new Error('The destination has moved.');
    let end = i;
    const shared = ordered[i]?.rank;
    if (shared && ordered[i - 1]?.rank === shared) {
      while (ordered[i - 1]?.rank === shared) i--;
      while (ordered[end]?.rank === shared) end++;
    }
    const group = ordered.slice(i, end).map(row => row.id);
    group.splice(beforeId === undefined ? 0 : ordered.findIndex(row => row.id === beforeId) - i, 0, id);
    let rank = ordered[i - 1]?.rank ?? null;
    const right = ordered[end]?.rank ?? null;
    return group.map((item): RegisterWrite => {
      rank = jitteredPositionBetween(rank, right, occupied);
      occupied.add(rank);
      return [map, item, 'placement', { parentId: sheetId, rank }];
    });
  };
  return {
    place,
    add(id: string, values: Record<string, unknown>) {
      if (map === 'csRecipients' && siblings.length >= 500) throw new Error('A sheet supports 500 recipients.');
      const writes = place(id);
      siblings.push({ id, rank: (writes[0][3] as Placement).rank });
      return [...fields(map, id, { ...rowDefaults[map], ...values, exists: true, sheetId }), ...writes];
    },
  };
}

export function addSheetRow(doc: Doc, replica: Replica, sheetId: string, map: RowMap, values: Record<string, unknown> = {}, origin?: unknown) {
  const id = crypto.randomUUID();
  editCallSheet(doc, replica, rowWriter(doc, sheetId, map).add(id, values), origin);
  return id;
}

export function moveSheetRow(doc: Doc, replica: Replica, sheetId: string, map: RowMap, id: string, beforeId?: string, origin?: unknown) {
  if (id !== beforeId) editCallSheet(doc, replica, rowWriter(doc, sheetId, map).place(id, beforeId), origin);
}

function castWrites(doc: Doc, sheetId: string, cast: CallSheet['source']['cast']) {
  const people = cleanNamedRecords<CharacterEntry>(Object.fromEntries(doc.getMap('characters')));
  const rows = rowWriter(doc, sheetId, 'csRecipients');
  return cast.flatMap(character => {
    const id = crypto.randomUUID();
    const actor = character.characterId ? Object.getOwnPropertyDescriptor(people, character.characterId)?.value?.actor : undefined;
    return [
      ...rows.add(id, { displayName: actor?.slice(0, 120) ?? '', department: 'Cast', job: character.name.slice(0, 120) }),
      ...(character.characterId ? fields('csRecipientCharacters', crypto.randomUUID(),
        { exists: true, recipientId: id, characterId: character.characterId }) : []),
    ];
  });
}

export function createCallSheet(doc: Doc, replica: Replica, day: ShootDay, origin?: unknown, id: string = crypto.randomUUID()) {
  const source = daySource(day);
  editCallSheet(doc, replica, [
    ...fields('csSheets', id, { exists: true, dayId: day.id, title: day.label, status: 'draft', source,
      sourceWarnings: capturedWarnings(day), generalCall: day.generalCall, weatherMode: 'unavailable', weather: null }),
    ...castWrites(doc, id, source.cast.slice(0, 500)),
  ], origin);
  return id;
}

export function dayDiff(sheet: CallSheet, day: ShootDay) {
  const source = daySource(day);
  const identity = castIdentity([...source.cast, ...sheet.source.cast], sheet.recipients);
  const assigned = new Set(sheet.recipients.flatMap(identity.rowKeys));
  return {
    source,
    missingCast: source.cast.filter(member => !assigned.has(identity.key(member.name, member.characterId))),
    changes: (['date', 'timezone', 'unit', 'dayLabel', 'scenes', 'cast', 'primaryLocation'] as const)
      .filter(key => key === 'cast' ?
        canonicalJson(comparableCast(sheet.source.cast)) !== canonicalJson(comparableCast(source.cast)) :
        canonicalJson(sheet.source[key]) !== canonicalJson(source[key])),
    callChanged: canonicalJson(sheet.generalCall) !== canonicalJson(day.generalCall),
    sourceConflict: sheet.warnings.includes(acceptanceConflictWarning(acceptedFields.csSheets.source)),
    callConflict: sheet.warnings.includes(acceptanceConflictWarning(acceptedFields.csSheets.generalCall)),
    stale: !sourceIsCurrent(sheet.source, day, source),
  };
}

export function refreshCallSheet(doc: Doc, replica: Replica, sheet: CallSheet, day: ShootDay,
  choices: { source: boolean; call: boolean; newCast: boolean }, origin?: unknown) {
  const diff = dayDiff(sheet, day);
  editCallSheet(doc, replica, [
    ...(choices.source && (diff.stale || diff.sourceConflict) ? fields('csSheets', sheet.id, { source: diff.source, sourceWarnings: capturedWarnings(day) }) : []),
    ...(choices.call && (diff.callChanged || diff.callConflict) ? fields('csSheets', sheet.id, { generalCall: day.generalCall }) : []),
    ...(choices.newCast ? castWrites(doc, sheet.id, diff.missingCast.slice(0, Math.max(0, 500 - sheet.recipients.length))) : []),
  ], origin);
}

function capturedWarnings(day: ShootDay) {
  return [...sourceWarnings(day), ...(day.totals.cast.length > 500 ? ['Some required cast could not fit in the 500-recipient roster.'] : [])];
}
