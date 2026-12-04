import { parseContactText } from './schema.js';
import type { Doc } from 'yjs';
import {
  canonicalJson, cleanNamedRecords, compareBytewise, plainProductionText, recoverProductionText, productionLimits, registerHasConflict,
  type CharacterEntry, type FieldVersion, type RegisterIndex,
} from '@inkwell/shared/kernel';
import {
  contactText, internalContactFields, personFieldKeys, readContactsRegisters, type CastKind, type ContactPlacement,
} from './schema.js';

const winner = (a: FieldVersion, b: FieldVersion) => b.t - a.t ||
  compareBytewise(b.writer, a.writer) || compareBytewise(b.operationId, a.operationId);
const value = <T>(fields: Map<string, FieldVersion[]> | undefined, name: string) =>
  fields?.get(name)?.[0]?.v as T | undefined;
const ordered = (a: { id: string; placement?: ContactPlacement }, b: { id: string; placement?: ContactPlacement }) =>
  compareBytewise(a.placement?.rank ?? '', b.placement?.rank ?? '') || compareBytewise(a.id, b.id);

export function personGroups(people: RegisterIndex, forwards: RegisterIndex) {
  const parents = new Map<string, string>();
  function root(id: string) {
    let parent = id;
    while (parents.has(parent)) parent = parents.get(parent)!;
    while (parents.has(id) && id !== parent) {
      const next = parents.get(id)!;
      parents.set(id, parent);
      id = next;
    }
    return parent;
  }
  for (const [from, targets] of forwards) for (const to of targets.keys()) {
    if (from === to) continue;
    const a = root(from), b = root(to);
    if (a !== b) parents.set(a, b);
  }
  const grouped = new Map<string, string[]>();
  for (const id of new Set([...people.keys(), ...parents.keys(), ...parents.values()])) {
    const key = root(id);
    let ids = grouped.get(key);
    if (!ids) grouped.set(key, ids = []);
    ids.push(id);
  }
  return [...grouped.values()].map(ids => ids.sort(compareBytewise));
}

export function mergedPersonFields(people: RegisterIndex, aliases: readonly string[]) {
  const fields = new Map<string, FieldVersion[]>();
  for (const alias of aliases) {
    for (const [field, versions] of people.get(alias) ?? []) {
      let history = fields.get(field);
      if (!history) fields.set(field, history = []);
      for (const version of versions) {
        history.push(version.supersedes === undefined ? { ...version, legacyGroup: alias } : version);
      }
    }
  }
  for (const versions of fields.values()) versions.sort(winner);
  return fields;
}

const conflictWarnings = (fields: Map<string, FieldVersion[]>) =>
  [...fields].filter(([field, versions]) => !internalContactFields.has(field) && registerHasConflict(versions))
    .map(([field]) => field).sort(compareBytewise).map(field => 'Conflicting ' + field);

function effectivePublicPermission(
  fields: Map<string, FieldVersion[]>,
  flagField: 'allowPublicPhone' | 'allowPublicEmail',
  valueField: 'workPhone' | 'workEmail',
  approvedField: 'publicPhoneApproved' | 'publicEmailApproved',
) {
  const flag = fields.get(flagField)?.[0];
  if (flag?.v !== true) return false;
  const surviving = value<string>(fields, valueField) ?? '';
  const approved = fields.get(approvedField)?.filter(entry => entry.t === flag.t && entry.writer === flag.writer) ?? [];
  return approved.length === 1 && approved[0].v === surviving;
}

export function projectContacts(doc: Doc) {
  const { maps, invalid, blocked } = readContactsRegisters(doc);
  const peopleIndex = maps.get('ctPeople')!;
  const resolution = new Map<string, string>();
  const tombstones: { id: string; displayName: string }[] = [];
  const hiddenPeople: { map: 'ctPeople'; id: string; label: string; warnings: string[]; fields: Map<string, FieldVersion[]> }[] = [];
  const people = personGroups(peopleIndex, maps.get('ctPersonForwards')!).flatMap(aliases => {
    const id = aliases.find(alias => peopleIndex.has(alias));
    if (id === undefined) return [];
    const fields = mergedPersonFields(peopleIndex, aliases);
    if (value(fields, 'exists') !== true) {
      const displayName = value<string>(fields, 'displayName') ?? '';
      if (value(fields, 'exists') === false) tombstones.push({ id, displayName });
      const warnings = conflictWarnings(fields);
      if (warnings.length) hiddenPeople.push({ map: 'ctPeople', id, label: displayName, warnings, fields });
      return [];
    }
    for (const alias of aliases) resolution.set(alias, id);
    const notes = aliases.flatMap(alias => {
      const root = contactText(alias);
      if (!doc.share.has(root)) return [];
      const text = plainProductionText(doc, root);
      return [{ id: alias, text: text?.toString() ?? '', invalid: !text }];
    });
    return [{
      id, aliases, fields, notes,
      displayName: value<string>(fields, 'displayName') ?? '',
      company: value<string>(fields, 'company') ?? '',
      workPhone: value<string>(fields, 'workPhone') ?? '',
      workEmail: value<string>(fields, 'workEmail') ?? '',
      archived: value(fields, 'archived') === true,
      allowPublicPhone: effectivePublicPermission(fields, 'allowPublicPhone', 'workPhone', 'publicPhoneApproved'),
      allowPublicEmail: effectivePublicPermission(fields, 'allowPublicEmail', 'workEmail', 'publicEmailApproved'),
      warnings: [
        ...(value(fields, 'displayName') === undefined ? ['Incomplete person'] : []),
        ...conflictWarnings(fields),
        ...(notes.some(note => note.invalid) ? ['Invalid production notes'] : []),
        ...(notes.some(note => note.text.length > productionLimits.localNote) ? ['Production notes exceed the editing limit'] : []),
      ],
    }];
  }).sort((a, b) => compareBytewise(a.displayName, b.displayName) || compareBytewise(a.id, b.id));
  const recoveryText = recoverProductionText(doc, root => {
    const id = parseContactText(root);
    return !!id && !resolution.has(id);
  });
  const byPerson = new Map(people.map(person => [person.id, person]));
  let characters = new Map<string, CharacterEntry>();
  try {
    const records = cleanNamedRecords<CharacterEntry>(Object.fromEntries(doc.getMap('characters')));
    characters = new Map(Object.values(records).filter(record => record.id.length <= productionLimits.id).map(record => [record.id, record]));
  }
  catch { /* A malformed legacy root has no usable characters. */ }
  const departments = [...maps.get('ctDepartments')!].flatMap(([id, fields]) => value(fields, 'exists') === true ? [{
    id, name: value<string>(fields, 'name') ?? '', placement: value<ContactPlacement>(fields, 'placement'),
    warnings: conflictWarnings(fields),
    placementVersion: fields.get('placement')?.map(version => version.operationId) ?? [],
    fields,
  }] : []).sort(ordered);
  const byDepartment = new Map(departments.map(department => [department.id, department]));
  const assignments = (map: 'ctCrew' | 'ctCasting') =>
    [...maps.get(map)!].flatMap(([id, fields]) => {
      if (value(fields, 'exists') !== true) return [];
      const storedPersonId = value<string>(fields, 'personId');
      const personId = storedPersonId === undefined ? undefined : resolution.get(storedPersonId);
      const startDate = value<string | null>(fields, 'startDate') ?? null;
      const endDate = value<string | null>(fields, 'endDate') ?? null;
      const warnings = [
        ...(!personId ? ['Missing person'] : byPerson.get(personId)?.archived ? ['Contact archived'] : []),
        ...(startDate && endDate && startDate > endDate ? ['Reversed date range'] : []),
        ...conflictWarnings(fields),
      ];
      return [{ id, storedPersonId, personId, startDate, endDate, warnings, fields }];
    });
  const crew = assignments('ctCrew').map(row => {
    const { fields } = row;
    const departmentId = value<string>(fields, 'departmentId');
    const placement = value<ContactPlacement>(fields, 'placement');
    const job = value<string>(fields, 'job');
    if (!departmentId || !byDepartment.has(departmentId)) row.warnings.push('Missing department');
    if (!placement || placement.parentId !== departmentId || job === undefined) row.warnings.push('Incomplete crew assignment');
    return { ...row, departmentId, placement, job: job ?? '' };
  }).sort(ordered);
  const casting = assignments('ctCasting').map(row => {
    const { fields } = row;
    const characterId = value<string>(fields, 'characterId');
    const kind = value<CastKind>(fields, 'kind');
    if (!characterId || !characters.has(characterId)) row.warnings.push('Missing character');
    if (!kind) row.warnings.push('Incomplete cast assignment');
    return { ...row, characterId, kind };
  }).sort((a, b) => compareBytewise(a.id, b.id));

  const castByCharacter = new Map<string, typeof casting>();
  for (const row of casting) {
    if (!row.characterId || (row.startDate && row.endDate && row.startDate > row.endDate)) continue;
    let group = castByCharacter.get(row.characterId);
    if (!group) castByCharacter.set(row.characterId, group = []);
    group.push(row);
  }
  for (const group of castByCharacter.values()) {
    group.sort((a, b) => compareBytewise(a.startDate ?? '', b.startDate ?? '') || compareBytewise(a.id, b.id));
    let latest: typeof group[number] | undefined;
    for (const row of group) {
      if (latest && (!latest.endDate || !row.startDate || latest.endDate >= row.startDate)) {
        if (!latest.warnings.includes('Overlapping cast assignments')) latest.warnings.push('Overlapping cast assignments');
        row.warnings.push('Overlapping cast assignments');
      }
      if (!latest || (latest.endDate && (!row.endDate || row.endDate > latest.endDate))) latest = row;
    }
  }
  tombstones.sort((a, b) => compareBytewise(a.displayName, b.displayName) || compareBytewise(a.id, b.id));
  const hiddenConflicts: {
    map: 'ctPeople' | 'ctDepartments' | 'ctCrew' | 'ctCasting';
    id: string;
    label: string;
    warnings: string[];
    fields: Map<string, FieldVersion[]>;
  }[] = [
    ...hiddenPeople,
    ...(['ctDepartments', 'ctCrew', 'ctCasting'] as const).flatMap(map =>
      [...maps.get(map)!].flatMap(([id, fields]) => {
        if (value(fields, 'exists') === true) return [];
        const warnings = conflictWarnings(fields);
        if (!warnings.length) return [];
        const label = map === 'ctDepartments'
          ? (value<string>(fields, 'name') ?? '')
          : map === 'ctCrew'
            ? (value<string>(fields, 'job') ?? '')
            : (characters.get(value<string>(fields, 'characterId') ?? '')?.name ?? (value<string>(fields, 'kind') ?? ''));
        return [{ map, id, label, warnings, fields }];
      })),
  ];
  return { recoveryText, hiddenConflicts, people, tombstones, byPerson, resolution, characters, departments, byDepartment, crew, casting, invalid, blocked };
}
export type Contacts = ReturnType<typeof projectContacts>;

export function previewContactMerge(directory: Contacts, first: string, second: string) {
  const a = directory.byPerson.get(first), b = directory.byPerson.get(second);
  if (!a || !b || first === second) return null;
  const id = compareBytewise(first, second) < 0 ? first : second;
  const combined = new Map<string, FieldVersion[]>();
  for (const key of new Set([...a.fields.keys(), ...b.fields.keys()])) {
    const versions = [...(a.fields.get(key) ?? []), ...(b.fields.get(key) ?? [])].sort(winner);
    combined.set(key, versions);
  }
  const chosen = new Map<string, unknown>();
  for (const key of new Set<string>([...personFieldKeys, ...combined.keys()])) {
    if (internalContactFields.has(key) || key === 'exists') continue;
    chosen.set(key, combined.get(key)?.[0]?.v);
  }
  const survivingPhone = (chosen.get('workPhone') as string | undefined) ?? '';
  const survivingEmail = (chosen.get('workEmail') as string | undefined) ?? '';
  const phoneAllowed = effectivePublicPermission(combined, 'allowPublicPhone', 'workPhone', 'publicPhoneApproved');
  const emailAllowed = effectivePublicPermission(combined, 'allowPublicEmail', 'workEmail', 'publicEmailApproved');
  const rawPhoneFlag = combined.get('allowPublicPhone')?.[0]?.v === true;
  const rawEmailFlag = combined.get('allowPublicEmail')?.[0]?.v === true;
  const resetPublicPhone = rawPhoneFlag && !phoneAllowed;
  const resetPublicEmail = rawEmailFlag && !emailAllowed;
  chosen.set('displayName', (chosen.get('displayName') as string | undefined) ?? '');
  chosen.set('company', (chosen.get('company') as string | undefined) ?? '');
  chosen.set('workPhone', survivingPhone);
  chosen.set('workEmail', survivingEmail);
  chosen.set('archived', chosen.get('archived') === true);
  chosen.set('allowPublicPhone', phoneAllowed);
  chosen.set('allowPublicEmail', emailAllowed);
  const inMerge = (row: { personId: string | undefined }) => row.personId === first || row.personId === second;
  const casting = directory.casting.filter(inMerge);
  const crew = directory.crew.filter(inMerge);
  const assignmentVersion = <T extends { id: string; fields: Map<string, FieldVersion[]> }>(rows: readonly T[], extra: (row: T) => unknown) =>
    [...rows].sort((left, right) => compareBytewise(left.id, right.id)).map(row => [
      row.id,
      extra(row),
      [...row.fields.entries()].sort(([left], [right]) => compareBytewise(left, right))
        .map(([key, versions]) => [key, versions.map(entry => entry.operationId)]),
    ]);
  const version = canonicalJson([
    a.id, b.id, a.aliases, b.aliases,
    [...combined.entries()].sort(([left], [right]) => compareBytewise(left, right))
      .map(([key, versions]) => [key, versions.map(entry => entry.operationId)]),
    assignmentVersion(casting, row => [row.characterId ?? null, row.characterId ? (directory.characters.get(row.characterId)?.name ?? null) : null, row.kind]),
    assignmentVersion(crew, row => [row.departmentId ?? null, row.departmentId ? (directory.byDepartment.get(row.departmentId)?.name ?? null) : null, row.job]),
  ]);
  return {
    id, chosen, resetPublicPhone, resetPublicEmail, version,
    casting, crew,
  };
}
