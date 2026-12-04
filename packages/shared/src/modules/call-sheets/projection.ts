import { parseSheetText } from './schema.js';
import type { Doc } from 'yjs';
export { canonicalJson } from '@inkwell/shared/kernel';
import { canonicalJson, canonicalName, cleanNamedRecords, compareBytewise, plainProductionText, productionTextVersion, recoverProductionText, productionLimits, registerHasConflict, registerHeads, resolveLocalTime, type CharacterEntry, type LocalTime, type FieldVersion, type RegisterIndex } from '@inkwell/shared/kernel';
import { textHash } from '@inkwell/shared/modules/breakdown';
import { scheduleDayFacts, type ShootDay } from '@inkwell/shared/modules/shooting-schedule';
import { acceptanceConflictWarning, acceptedField, field, publicContactBasis, publicContactFields, readCallSheetRegisters, sheetText, timeFields, type DaySource, type Placement,
  type RecipientTimes, type WeatherMode, type WeatherSnapshot } from './schema.js';

function sourceFields(day: ShootDay): Omit<DaySource, 'sourceHash'> {
  const scenes = day.strips.flatMap(strip => {
    if (strip.status !== 'active' || !strip.scene || !strip.ref) return [];
    const { number, heading } = strip.scene.snapshot;
    return [{ stripId: strip.id, ...strip.ref, number, heading, eighths: strip.eighths, review: strip.review }];
  });
  return {
    dayId: day.id, date: day.date, timezone: day.timezone, unit: day.unit, dayLabel: day.label,
    scenes, cast: day.totals.cast.map(({ key, name, characterId }) => ({ key, name, characterId })),
    primaryLocation: day.location ? { id: day.location.id, name: day.location.name, address: day.location.address ?? '' } : null,
  };
}

function sourceFacts(day: ShootDay) {
  return { generalCall: scheduleDayFacts(day).generalCall ?? day.generalCall, warnings: sourceWarnings(day) };
}

type SourceFields = Omit<DaySource, 'sourceHash'>;

export function legacyDayHash(day: ShootDay, source = sourceFields(day)) {
  return textHash(canonicalJson({ ...source, ...sourceFacts(day),
    estimates: day.strips.filter(strip => strip.status === 'active').map(strip => [strip.id, strip.minutes]) }));
}

function dayFactsHash(day: ShootDay) {
  // The schedule projection determines strip order, including ties.
  return textHash(canonicalJson({ ...sourceFacts(day),
    estimates: day.strips.filter(strip => strip.status === 'active').map(strip => [strip.kind, strip.minutes]) }));
}

function explicitCharacter({ characterId, name }: DaySource['cast'][number]) {
  return characterId === 'auto-character:' + canonicalName(name) ? null : characterId;
}

export function comparableCast(cast: DaySource['cast']) {
  return cast.map(member => canonicalJson([member.name, explicitCharacter(member)])).sort(compareBytewise);
}

export function daySource(day: ShootDay): DaySource {
  const source = sourceFields(day);
  return { ...source, sourceHash: sourceFingerprint(source, dayFactsHash(day)) };
}

export function sourceFingerprint({ dayId, scenes, cast, primaryLocation, ...day }: SourceFields, facts: string) {
  const content = {
    ...day,
    scenes: scenes.map(({ stripId, docId, sceneId, ...scene }) => scene),
    cast: cast.map(member => canonicalJson([member.name, !!explicitCharacter(member)])).sort(compareBytewise),
    primaryLocation: primaryLocation && { name: primaryLocation.name, address: primaryLocation.address },
  };
  return 'v3:' + textHash(canonicalJson(content)) + ':' + facts;
}

export function sourceIsCurrent(saved: DaySource, day: ShootDay, current = daySource(day)) {
  // The fingerprint survives a remap. Compare the remapped snapshot's references
  // explicitly so replacing a scene or a linked record still marks the draft stale.
  if (saved.dayId !== current.dayId ||
    canonicalJson(saved.scenes) !== canonicalJson(current.scenes) ||
    canonicalJson(saved.primaryLocation) !== canonicalJson(current.primaryLocation) ||
    canonicalJson(comparableCast(saved.cast)) !== canonicalJson(comparableCast(current.cast))) return false;

  const { sourceHash, ...snapshot } = saved;
  const facts = current.sourceHash.split(':')[2];
  if (sourceFingerprint(snapshot, facts) !== current.sourceHash) return false;
  if (sourceHash.startsWith('v3:')) return sourceHash === current.sourceHash;
  if (sourceHash.startsWith('v2:')) return sourceHash === 'v2:' + textHash(canonicalJson(snapshot)) + ':' + facts;
  return sourceHash === legacyDayHash(day, snapshot);
}

export function sourceWarnings(day: ShootDay) {
  return [...scheduleDayFacts(day).warnings,
    ...(day.strips.some(strip => strip.status === 'unavailable') ? ['Some source scripts are unavailable.'] : [])];
}

export function weatherSite(sheet: Pick<CallSheet, 'source' | 'locations'>) {
  return textHash(canonicalJson([sheet.source.primaryLocation, sheet.locations.filter(row => row.kind === 'set')
    .map(({ label, address }) => [label, address])]));
}

function fieldOpIds(fields: Map<string, FieldVersion[]> | undefined) {
  if (!fields) return [];
  return [...fields.entries()]
    .sort(([a], [b]) => compareBytewise(a, b))
    .map(([key, versions]) => [key, versions.map(version => version.operationId)]);
}

function registerVersions(
  sheet: CallSheet,
  registers: ReadonlyMap<string, RegisterIndex>,
) {
  const sheetOps = fieldOpIds(registers.get('csSheets')?.get(sheet.id));
  const childRows = (map: 'csRecipients' | 'csLocations' | 'csPublicContacts') => {
    const entries: [string, unknown][] = [];
    for (const [id, fields] of registers.get(map) ?? []) {
      if (fields.get('sheetId')?.some(version => version.v === sheet.id)) entries.push([id, fieldOpIds(fields)]);
    }
    return entries.sort(([a], [b]) => compareBytewise(a, b));
  };
  const recipientRows = childRows('csRecipients');
  const recipientIds = new Set(recipientRows.map(([id]) => id));
  const recipientCharacters: [string, unknown][] = [];
  for (const [id, fields] of registers.get('csRecipientCharacters') ?? []) {
    if (fields.get('recipientId')?.some(version => typeof version.v === 'string' && recipientIds.has(version.v))) {
      recipientCharacters.push([id, fieldOpIds(fields)]);
    }
  }
  recipientCharacters.sort(([a], [b]) => compareBytewise(a, b));
  return [sheetOps, recipientRows, recipientCharacters, childRows('csLocations'), childRows('csPublicContacts')];
}

const draftVersions = new WeakMap<CallSheet, unknown>();

export function draftPublicationBasis(draft: CallSheet) {
  return canonicalJson([draft, draftVersions.get(draft) ?? []]);
}

export async function draftDigest(draft: CallSheet) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draftPublicationBasis(draft)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export const rowDefaults = {
  csRecipients: { contactId: null, contactSnapshotHash: null, displayName: '', department: '', job: '', phone: '', email: '',
    call: null, makeup: null, costume: null, transport: null, ready: null },
  csLocations: { locationId: null, kind: 'other', label: '', address: '', directions: '', phone: '' },
  csPublicContacts: { contactId: null, label: '', phone: '', email: '', approved: false },
} satisfies Record<string, Record<string, unknown>>;
type Placed = { id: string; placement: Placement };
export type Recipient = Placed & RecipientTimes & {
  contactId: string | null; contactSnapshotHash: string | null; displayName: string; department: string; job: string;
  phone: string; email: string; characterIds: string[]; instructions: string;
};
export type Location = Placed & Omit<typeof rowDefaults.csLocations, 'locationId'> & { locationId: string | null };
export type PublicContact = Placed & Omit<typeof rowDefaults.csPublicContacts, 'contactId'> & { contactId: string | null };
export type CallSheet = {
  id: string; dayId: string; title: string; status: 'draft' | 'archived'; source: DaySource;
  generalCall: LocalTime | null; weatherMode: WeatherMode; weather: WeatherSnapshot | null;
  notices: string; privateNotes: string; recipients: Recipient[]; locations: Location[]; publicContacts: PublicContact[];
  warnings: string[];
};

export function projectCallSheets(doc: Doc) {
  const input = readCallSheetRegisters(doc);
  const sheets = new Map<string, CallSheet>();
  let invalid = input.invalid;
  const text = (id: string, kind: Parameters<typeof sheetText>[1]) => {
    const root = sheetText(id, kind);
    const value = plainProductionText(doc, root);
    if (!value && doc.share.has(root)) invalid++;
    return value?.toString() ?? '';
  };
  const sheetIndex = input.maps.get('csSheets')!;
  for (const id of sheetIndex.keys()) {
    if (field(sheetIndex, id, 'exists') !== true) continue;
    const get = <T>(key: string) => field<T>(sheetIndex, id, key);
    const source = get<DaySource>('source'), dayId = get<string>('dayId');
    if (!source || !dayId || source.dayId !== dayId) { invalid++; continue; }
    sheets.set(id, {
      id, dayId, source, title: get<string>('title') ?? '', status: get<CallSheet['status']>('status') ?? 'draft',
      generalCall: get<LocalTime>('generalCall') ?? null, weatherMode: get<WeatherMode>('weatherMode') ?? 'unavailable',
      weather: get<WeatherSnapshot>('weather') ?? null, notices: text(id, 'notices'), privateNotes: text(id, 'privateNotes'),
      recipients: [], locations: [], publicContacts: [], warnings: [],
    });
  }
  const links = new Map<string, Set<string>>();
  const characters = input.maps.get('csRecipientCharacters')!;
  for (const id of characters.keys()) {
    if (field(characters, id, 'exists') !== true) continue;
    const recipientId = field<string>(characters, id, 'recipientId'), characterId = field<string>(characters, id, 'characterId');
    if (!recipientId || !characterId) { invalid++; continue; }
    let ids = links.get(recipientId);
    if (!ids) links.set(recipientId, ids = new Set());
    ids.add(characterId);
  }
  for (const map of ['csRecipients', 'csLocations', 'csPublicContacts'] as const) {
    const index = input.maps.get(map)!;
    for (const id of index.keys()) {
      if (field(index, id, 'exists') !== true) continue;
      const sheetId = field<string>(index, id, 'sheetId'), placement = field<Placement>(index, id, 'placement');
      const sheet = sheetId ? sheets.get(sheetId) : undefined;
      if (!sheet || !placement || placement.parentId !== sheetId) { invalid++; continue; }
      const row = Object.fromEntries(Object.entries(rowDefaults[map]).map(([key, fallback]) =>
        [key, field(index, id, key) ?? fallback]));
      if (map === 'csRecipients') sheet.recipients.push({
        ...row, id, placement, characterIds: [...(links.get(id) ?? [])].sort(compareBytewise), instructions: text(id, 'instructions'),
      } as Recipient);
      if (map === 'csLocations') sheet.locations.push({ ...row, id, placement } as Location);
      if (map === 'csPublicContacts') {
        const { label, phone, email } = row;
        const versions = index.get(id)!;
        const accepted = versions.get('approval')?.[0];
        const approval = accepted?.v as { label: string; phone: string; email: string; basis?: (string | null)[] } | null | undefined;
        const matchesVersion = approval?.basis
          ? canonicalJson(approval.basis) === canonicalJson(publicContactBasis(index, id))
          : accepted && publicContactFields.every(key => (versions.get(key)?.[0]?.t ?? 0) <= accepted.t);
        const approved = row.approved === true && !!matchesVersion && !!approval &&
          approval.label === label && approval.phone === phone && approval.email === email;
        sheet.publicContacts.push({ ...row, id, placement, approved } as PublicContact);
      }
    }
  }
  let namedCharacters: Record<string, CharacterEntry> = {};
  try { namedCharacters = cleanNamedRecords<CharacterEntry>(Object.fromEntries(doc.getMap('characters'))); }
  catch { /* The cast snapshots still provide labels if the character map is damaged. */ }
  for (const sheet of sheets.values()) {
    const byOrder = (a: Placed, b: Placed) => compareBytewise(a.placement.rank, b.placement.rank) || compareBytewise(a.id, b.id);
    sheet.recipients.sort(byOrder);
    sheet.locations.sort(byOrder);
    sheet.publicContacts.sort(byOrder);
    const conflicts = new Set<string>();
    const check = (map: string, id: string) => {
      for (const [key, versions] of input.maps.get(map)?.get(id) ?? []) {
        const label = acceptedField(map, key);
        if (label && registerHasConflict(versions)) {
          conflicts.add(acceptanceConflictWarning(label));
        }
      }
    };
    check('csSheets', sheet.id);
    for (const row of sheet.recipients) check('csRecipients', row.id);
    for (const row of sheet.publicContacts) check('csPublicContacts', row.id);
    const savedCast = registerHeads(sheetIndex.get(sheet.id)?.get('source') ?? [])
      .flatMap(version => (version.v as DaySource).cast);
    sheet.warnings = [...new Set([
      ...[...conflicts].sort(compareBytewise),
      ...(field<string[]>(sheetIndex, sheet.id, 'sourceWarnings') ?? []),
      ...sheetWarnings(sheet, savedCast, namedCharacters, field<string | null>(sheetIndex, sheet.id, 'weatherSite')),
    ])];
  }
  for (const sheet of sheets.values()) {
    const roots = [sheetText(sheet.id, 'notices'), sheetText(sheet.id, 'privateNotes'),
      ...sheet.recipients.map(row => sheetText(row.id, 'instructions'))];
    draftVersions.set(sheet, [registerVersions(sheet, input.maps),
      roots.map(root => productionTextVersion(plainProductionText(doc, root)))]);
  }
  const visibleRecipients = new Set([...sheets.values()].flatMap(sheet => sheet.recipients.map(row => row.id)));
  const recoveryText = recoverProductionText(doc, root => {
    const note = parseSheetText(root);
    return !!note && (note.field === 'instructions'
      ? !visibleRecipients.has(note.id) : !sheets.has(note.id));
  });
  return { recoveryText, sheets: [...sheets.values()].sort((a, b) => compareBytewise(a.id, b.id)), invalid, blocked: input.blocked, registers: input.maps };
}

export function timeError(source: DaySource, time: LocalTime | null) {
  return source.date && time ? resolveLocalTime(source.date, source.timezone, time).error : undefined;
}

export function castIdentity(cast: DaySource['cast'], recipients: Recipient[], characters?: Readonly<Record<string, CharacterEntry>>) {
  const names = new Map<string, string>();
  const ids = new Map<string, Set<string>>();
  const cue = (name: string) => canonicalName(name.slice(0, 120));
  function link(name: string, id: string) {
    const key = cue(name);
    if (!key) return;
    if (!names.has(id)) names.set(id, name);
    let choices = ids.get(key);
    if (!choices) ids.set(key, choices = new Set());
    choices.add(id);
  }
  for (const member of cast) if (member.characterId) link(member.name, member.characterId);
  const known = new Set(names.keys());
  // The saved source can be the unresolved peer's snapshot after a merge.
  for (const row of recipients) {
    for (const id of row.characterIds) {
      const name = characters && Object.getOwnPropertyDescriptor(characters, id)?.value?.name;
      if (name) link(name, id);
      else if (!known.has(id) && row.department === 'Cast' && row.characterIds.length === 1) link(row.job, id);
    }
  }
  function key(name: string, id: string | null) {
    if (id) return 'id:' + id;
    const canonical = cue(name);
    const choices = ids.get(canonical);
    return choices?.size === 1 ? 'id:' + [...choices][0] : 'cue:' + canonical;
  }
  return {
    key,
    rowKeys: (row: Recipient) => row.characterIds.length ? row.characterIds.map(id => key('', id)) :
      row.department === 'Cast' && cue(row.job) ? [key(row.job, null)] : [],
    label: (key: string) => key.startsWith('id:') ? names.get(key.slice(3)) ?? key.slice(3) : key.slice(4),
  };
}

function sheetWarnings(sheet: CallSheet, cast: DaySource['cast'], characters: Readonly<Record<string, CharacterEntry>>, acceptedSite?: string | null) {
  const identity = castIdentity(cast, sheet.recipients, characters);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of sheet.recipients) for (const key of identity.rowKeys(row)) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return [
    !sheet.source.date && 'Set the shoot date.',
    !sheet.generalCall && 'Set the general call.',
    !!timeError(sheet.source, sheet.generalCall) && 'Review the general call time.',
    !sheet.source.primaryLocation?.address && !sheet.locations.some(row => row.kind === 'set' && row.address) && 'Enter the set address.',
    ...[...duplicates].sort(compareBytewise).map(key => key.startsWith('id:') ?
      'Duplicate recipient rows for the same character: ' + identity.label(key) + '. Review the roster.' :
      'Duplicate unlinked cast suggestions for ' + identity.label(key) + '. Review the roster.'),
    !sheet.recipients.length && 'Add recipients.',
    sheet.recipients.some(row => !row.displayName.trim()) && 'Some recipients are missing a name.',
    sheet.recipients.length > 500 && 'More than 500 recipients. Review the merged roster.',
    sheet.recipients.some(row => timeFields.some(key => timeError(sheet.source, row[key]))) && 'Review individual call times.',
    (!sheet.weather || sheet.weatherMode === 'unavailable') && 'Weather unavailable.',
    sheet.weather && (sheet.weather.stale || (acceptedSite && acceptedSite !== weatherSite(sheet)) || sheet.weather.forecastDate !== sheet.source.date ||
      sheet.weather.timezone !== sheet.source.timezone) && 'Review stale or mismatched weather.',
    [sheet.notices, sheet.privateNotes, ...sheet.recipients.map(row => row.instructions)]
      .some(text => text.length > productionLimits.localNote) && 'Some notes exceed the local editing limit.',
  ].filter((warning): warning is string => typeof warning === 'string');
}
