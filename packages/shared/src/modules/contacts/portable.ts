import type { Doc } from 'yjs';
import { compareBytewise, plainObject, plainProductionText, productionLimits, readOperation, tupleKey, type Operation } from '@inkwell/shared/kernel';
import { contactsMaps, contactsSchema, contactText, parseContactText, readContactsRegisters, type ContactsMap, type ContactPlacement } from './schema.js';

export type PortableContacts = {
  version: 1;
  rows: [ContactsMap, string, Operation][];
  texts: [string, string][];
};

export function parseContactsArchive(raw: unknown): PortableContacts {
  const fail = () => { throw new Error('Invalid Contacts data. Export a new archive from the source project.'); };
  if (!plainObject(raw) || raw.version !== 1 || Object.keys(raw).length !== 3 ||
    !Array.isArray(raw.rows) || !Array.isArray(raw.texts)) return fail();
  const keys = new Set<string>(), counts = new Map<string, number>(), ids = new Map<string, Set<string>>();
  for (const row of raw.rows) {
    if (!Array.isArray(row) || row.length !== 3 || !contactsMaps.includes(row[0]) || typeof row[1] !== 'string') return fail();
    const [map, key, value] = row;
    const op = readOperation(contactsSchema, map, key, value);
    const address = tupleKey([map, key]);
    if (!op || keys.has(address)) return fail();
    keys.add(address);
    const count = (counts.get(map) ?? 0) + 1;
    counts.set(map, count);
    let entities = ids.get(map);
    if (!entities) ids.set(map, entities = new Set());
    entities.add(op.id);
    if (count > productionLimits.operationsPerMap || entities.size > productionLimits.entities) return fail();
  }
  const names = new Set<string>();
  for (const row of raw.texts) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !parseContactText(row[0]) ||
      typeof row[1] !== 'string' || row[1].length > productionLimits.hardStoredNote || names.has(row[0])) return fail();
    names.add(row[0]);
    if (names.size > productionLimits.entities) return fail();
  }
  return raw as PortableContacts;
}

export function parseProjectContactsArchive(raw: unknown, projectId: string) {
  if (!plainObject(raw) || Object.keys(raw).length !== 2 || raw.projectId !== projectId) {
    throw new Error('Choose a valid Contacts archive from this project.');
  }
  return { projectId, contacts: parseContactsArchive(raw.contacts) };
}

export function collectContacts(project: Doc): PortableContacts {
  const regs = readContactsRegisters(project);
  if (regs.invalid || regs.blocked) throw new Error('Repair invalid Contacts operations before exporting.');
  const rows: PortableContacts['rows'] = [];
  for (const [map, index] of regs.maps) for (const [id, fields] of index) {
    for (const [field, versions] of fields) for (const { operationId, ...op } of versions) {
      rows.push([map as ContactsMap, tupleKey([id, field, operationId]), structuredClone(op)]);
    }
  }
  const texts: PortableContacts['texts'] = [];
  for (const root of project.share.keys()) {
    if (!parseContactText(root)) continue;
    const text = plainProductionText(project, root);
    if (!text) throw new Error('Repair invalid Contacts text before exporting.');
    texts.push([root, text.toString()]);
  }
  return { version: 1, rows, texts };
}

export function restoreContactsArchive(project: Doc, raw: unknown) {
  if (raw === undefined) return;
  const block = parseContactsArchive(raw);
  const maps = contactsMaps.map(map => project.getMap(map));
  const texts = [...new Set([...project.share.keys()].filter(parseContactText).concat(block.texts.map(([root]) => root)))]
    .map(root => project.getText(root));
  project.transact(() => {
    for (const map of maps) map.clear();
    for (const text of texts) text.delete(0, text.length);
    for (const [map, key, op] of block.rows) project.getMap(map).set(key, structuredClone(op));
    for (const [root, text] of block.texts) if (text) project.getText(root).insert(0, text);
  });
}

export function duplicateContacts(source: Doc, target: Doc, allocate: (oldId: string, newId?: string) => string,
  characterId: (id: string) => string = id => id) {
  const block = collectContacts(source);
  const ids = new Set<string>(block.texts.map(([root]) => parseContactText(root)!));
  for (const [map, key, { v }] of block.rows) {
    const [id, field] = JSON.parse(key) as string[];
    ids.add(id);
    if (map === 'ctPersonForwards') ids.add(field);
    if (field === 'personId' || field === 'departmentId') ids.add(v as string);
    if (field === 'placement' && (v as ContactPlacement).parentId !== null) ids.add((v as ContactPlacement).parentId!);
  }
  const sortedIds = [...ids].sort(compareBytewise);
  const newIds = sortedIds.map(() => crypto.randomUUID()).sort(compareBytewise);
  sortedIds.forEach((id, index) => allocate(id, newIds[index]));
  restoreContactsArchive(target, {
    version: 1,
    rows: block.rows.map(([map, key, op]) => {
      const [id, field, opId] = JSON.parse(key) as string[];
      let v = op.v;
      if (map !== 'ctPersonForwards') {
        if (field === 'personId' || field === 'departmentId') v = allocate(v as string);
        if (field === 'characterId') v = characterId(v as string);
        if (field === 'placement') {
          const placement = v as ContactPlacement;
          v = { ...placement, parentId: placement.parentId === null ? null : allocate(placement.parentId) };
        }
      }
      return [map, tupleKey([allocate(id), map === 'ctPersonForwards' ? allocate(field) : field, opId]), { ...op, v }];
    }),
    texts: block.texts.map(([root, text]) => [contactText(allocate(parseContactText(root)!)), text]),
  });
}
