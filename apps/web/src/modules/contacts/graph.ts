import type { Doc } from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { type GraphFragment } from '@inkwell/shared/extensions';
import { projectContacts } from '@inkwell/shared/modules/contacts';
import { projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import type { GraphBuildSnapshot } from '../../core/modules/api.js';

export function subscribe(project: Doc, update: () => void) {
  project.on('update', update);
  return () => project.off('update', update);
}

export function build({ project, base }: GraphBuildSnapshot): GraphFragment {
  const directory = projectContacts(project);
  const nodes: GraphFragment['nodes'] = [], edges: GraphFragment['edges'] = [];
  const ids = new Set(base.nodes.map(node => node.id));
  const characters = new Map(base.nodes.filter(node => node.kind === 'character').map(node => [node.recordId, node.id]));
  function node(kind: string, recordId: string, label: string, exists = true) {
    const id = kind + ':' + recordId;
    ids.add(id);
    nodes.push({ id, kind, recordId, label, exists, tags: [], order: nodes.length });
    return id;
  }
  function connect(from: string, to?: string) {
    if (to && ids.has(from) && ids.has(to)) edges.push({ id: tupleKey(['contacts.assignment', from, to]), source: from, target: to, kind: 'contacts.assignment' });
  }
  for (const person of directory.people) node('contact-person', person.id, person.displayName || 'Unnamed person', !person.archived);
  for (const part of directory.departments) node('contact-department', part.id, part.name || 'Unnamed department');
  for (const row of directory.crew) {
    const person = row.personId && directory.byPerson.get(row.personId);
    const department = row.departmentId && directory.byDepartment.get(row.departmentId);
    const id = node('crew', row.id, [person && person.displayName, row.job, department && department.name].filter(Boolean).join(' · ') || 'Crew assignment');
    if (row.personId) connect(id, 'contact-person:' + row.personId);
    if (row.departmentId) connect(id, 'contact-department:' + row.departmentId);
  }
  for (const row of directory.casting) if (row.personId && row.characterId) {
    connect('contact-person:' + row.personId, characters.get(row.characterId));
  }
  for (const sheet of projectCallSheets(project).sheets) for (const row of sheet.recipients) {
    const person = row.contactId && directory.resolution.get(row.contactId);
    if (person) {
      connect('contact-person:' + person, 'call-sheet:' + sheet.id);
      connect('contact-person:' + person, 'shoot-day:' + sheet.dayId);
    }
  }
  const unique = new Map(edges.map(edge => [edge.id, edge]));
  return { nodes, edges: [...unique.values()] };
}
