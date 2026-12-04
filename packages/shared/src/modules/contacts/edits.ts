import type { Doc } from 'yjs';
import { canonicalJson, compareBytewise, registerHasConflict, writeOperations, type FieldVersion, type RegisterIndex, type RegisterWrite, type Replica } from '@inkwell/shared/kernel';
import { jitteredPositionBetween } from '../../production/positions.js';
import { contactsSchema, readContactsRegisters, type ContactPlacement, type ContactsMap } from './schema.js';
import { mergedPersonFields, personGroups, previewContactMerge, projectContacts } from './projection.js';

export function contactFields(map: ContactsMap, id: string, values: Record<string, unknown>): RegisterWrite[] {
  return Object.entries(values).map(([key, value]) => [map, id, key, value]);
}

function buildEffectiveForwards(existing: RegisterIndex, writes: readonly RegisterWrite[]): RegisterIndex {
  const forwardWrites = writes.filter(([map]) => map === 'ctPersonForwards');
  if (!forwardWrites.length) return existing;
  const next: RegisterIndex = new Map();
  for (const [from, targets] of existing) next.set(from, new Map(targets));
  for (const [, from, to] of forwardWrites) {
    let targets = next.get(from);
    if (!targets) next.set(from, targets = new Map());
    if (!targets.has(to)) targets.set(to, []);
  }
  return next;
}

function currentMergedValue(doc: Doc, writes: readonly RegisterWrite[], id: string, field: 'workPhone' | 'workEmail') {
  for (let i = writes.length - 1; i >= 0; i--) {
    const [map, rowId, key, val] = writes[i];
    if (map === 'ctPeople' && rowId === id && key === field && typeof val === 'string') return val;
  }
  const { maps } = readContactsRegisters(doc);
  const people = maps.get('ctPeople')!;
  const forwards = buildEffectiveForwards(maps.get('ctPersonForwards')!, writes);
  const aliases = personGroups(people, forwards).find(group => group.includes(id)) ?? [id];
  const fields = mergedPersonFields(people, aliases);
  const current = fields.get(field)?.[0]?.v;
  return typeof current === 'string' ? current : '';
}

export function editContacts(doc: Doc, replica: Replica, writes: readonly RegisterWrite[], origin?: unknown) {
  const extra: RegisterWrite[] = [];
  for (const [map, id, field, value] of writes) {
    if (map !== 'ctPeople' || value !== true) continue;
    if (field === 'allowPublicPhone' && !writes.some(([m, r, f]) => m === 'ctPeople' && r === id && f === 'publicPhoneApproved')) {
      extra.push(['ctPeople', id, 'publicPhoneApproved', currentMergedValue(doc, writes, id, 'workPhone')]);
    }
    if (field === 'allowPublicEmail' && !writes.some(([m, r, f]) => m === 'ctPeople' && r === id && f === 'publicEmailApproved')) {
      extra.push(['ctPeople', id, 'publicEmailApproved', currentMergedValue(doc, writes, id, 'workEmail')]);
    }
  }
  const allWrites = extra.length ? [...writes, ...extra] : writes;
  writeOperations(doc, contactsSchema, replica, allWrites, origin, map => map !== 'ctPersonForwards',
    allWrites.some(([map]) => map === 'ctPeople') ? maps => {
      const people = maps.get('ctPeople')!;
      const forwards = buildEffectiveForwards(maps.get('ctPersonForwards')!, allWrites);
      const fieldsByAlias = new Map<string, Map<string, FieldVersion[]>>();
      for (const aliases of personGroups(people, forwards)) {
        if (aliases.length < 2) continue;
        const fields = mergedPersonFields(people, aliases);
        for (const alias of aliases) fieldsByAlias.set(alias, fields);
      }
      return (map, id, field) => map === 'ctPeople' ? fieldsByAlias.get(id)?.get(field) : undefined;
    } : undefined);
}

type OrderedMap = 'ctDepartments' | 'ctCrew';
function positions(doc: Doc, map: OrderedMap, id: string, parentId: string | null, before?: string): RegisterWrite[] {
  const siblings: { id: string; rank: string }[] = [];
  const occupied = new Set<string>();
  for (const [entity, fields] of readContactsRegisters(doc).maps.get(map)!) {
    const versions = fields.get('placement') ?? [];
    for (const version of versions) occupied.add((version.v as ContactPlacement).rank);
    const placement = versions[0]?.v as ContactPlacement | undefined;
    if (entity !== id && placement?.parentId === parentId && fields.get('exists')?.[0]?.v === true) {
      siblings.push({ id: entity, rank: placement.rank });
    }
  }
  siblings.sort((a, b) => compareBytewise(a.rank, b.rank) || compareBytewise(a.id, b.id));
  const index = before === undefined ? siblings.length : siblings.findIndex(row => row.id === before);
  if (index < 0) throw new Error('The destination has moved.');
  let left = index, right = index;
  if (siblings[index] && siblings[index - 1]?.rank === siblings[index].rank) {
    const tied = siblings[index].rank;
    while (siblings[left - 1]?.rank === tied) left--;
    while (siblings[right]?.rank === tied) right++;
  }
  const group = siblings.slice(left, right).map(row => row.id);
  group.splice(index - left, 0, id);
  let rank = siblings[left - 1]?.rank ?? null;
  return group.map(entity => {
    rank = jitteredPositionBetween(rank, siblings[right]?.rank ?? null, occupied);
    occupied.add(rank);
    return [map, entity, 'placement', { parentId, rank }];
  });
}

export function addContactRecord(doc: Doc, replica: Replica, map: Exclude<ContactsMap, 'ctPersonForwards'>,
  values: Record<string, unknown>, origin?: unknown, id: string = crypto.randomUUID()) {
  const start = values.startDate, end = values.endDate;
  if (typeof start === 'string' && typeof end === 'string' && start > end) throw new Error('End date must be on or after start date.');
  const placement = map === 'ctDepartments' ? positions(doc, map, id, null) :
    map === 'ctCrew' ? positions(doc, map, id, values.departmentId as string) : [];
  editContacts(doc, replica, [...contactFields(map, id, { ...values, exists: true }), ...placement], origin);
  return id;
}

export function moveDepartment(doc: Doc, replica: Replica, id: string, before?: string, origin?: unknown) {
  if (id !== before) editContacts(doc, replica, positions(doc, 'ctDepartments', id, null, before), origin);
}

export function mergeContacts(doc: Doc, replica: Replica, first: string, second: string, origin?: unknown) {
  const directory = projectContacts(doc);
  const a = directory.resolution.get(first), b = directory.resolution.get(second);
  if (!a || !b || a === b) throw new Error('Choose two distinct people to merge.');
  const preview = previewContactMerge(directory, a, b);
  const writes: RegisterWrite[] = [['ctPersonForwards', a, b, true]];
  if (preview?.resetPublicPhone) writes.push(['ctPeople', preview.id, 'allowPublicPhone', false]);
  if (preview?.resetPublicEmail) writes.push(['ctPeople', preview.id, 'allowPublicEmail', false]);
  editContacts(doc, replica, writes, origin);
}

export function updateContactAssignment(doc: Doc, replica: Replica, map: 'ctCrew' | 'ctCasting', id: string,
  values: Record<string, string | null>, origin?: unknown) {
  const fields = readContactsRegisters(doc).maps.get(map)!.get(id);
  const start = Object.prototype.hasOwnProperty.call(values, 'startDate')
    ? values.startDate : (fields?.get('startDate')?.[0]?.v as string | null | undefined ?? null);
  const end = Object.prototype.hasOwnProperty.call(values, 'endDate')
    ? values.endDate : (fields?.get('endDate')?.[0]?.v as string | null | undefined ?? null);
  if (typeof start === 'string' && typeof end === 'string' && start > end) {
    throw new Error('End date must be on or after start date.');
  }
  const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    (fields?.get(key)?.[0]?.v ?? null) !== value || registerHasConflict(fields?.get(key))));
  const nextDept = typeof changed.departmentId === 'string'
    ? changed.departmentId : (fields?.get('departmentId')?.[0]?.v as string | undefined);
  const currentPlacement = fields?.get('placement')?.[0]?.v as ContactPlacement | undefined;
  const needsPlacement = map === 'ctCrew' && typeof nextDept === 'string' && (
    typeof changed.departmentId === 'string' ||
    (currentPlacement !== undefined && currentPlacement.parentId !== nextDept) ||
    (Object.prototype.hasOwnProperty.call(values, 'departmentId') && registerHasConflict(fields?.get('placement')))
  );
  const placement = needsPlacement ? positions(doc, map, id, nextDept) : [];
  const writes = [...contactFields(map, id, changed), ...placement];
  if (writes.length) editContacts(doc, replica, writes, origin);
}

export function departmentOrder(doc: Doc) {
  const { departments } = projectContacts(doc);
  return {
    departments,
    basis: canonicalJson(departments.map(({ id, placement, placementVersion }) => [id, placement?.rank ?? null, placementVersion])),
  };
}

export function refreshDepartmentPositions(doc: Doc, replica: Replica, basis: string, origin?: unknown) {
  const current = departmentOrder(doc);
  if (current.basis !== basis) throw new Error('Department order changed. Review the current order.');
  const occupied = new Set<string>();
  for (const fields of readContactsRegisters(doc).maps.get('ctDepartments')!.values()) {
    for (const version of fields.get('placement') ?? []) occupied.add((version.v as ContactPlacement).rank);
  }
  let rank: string | null = null;
  const writes = current.departments.map(({ id }): RegisterWrite => {
    rank = jitteredPositionBetween(rank, null, occupied);
    occupied.add(rank);
    return ['ctDepartments', id, 'placement', { parentId: null, rank }];
  });
  editContacts(doc, replica, writes, origin);
}
