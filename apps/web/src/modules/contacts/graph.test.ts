import * as Y from 'yjs';
import { expect, test } from 'vitest';
import { addContactRecord, contactText, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { build } from './graph.js';

test('crew graph uses assignment identity, follows merge forwards and excludes work details', () => {
  const project = new Y.Doc(), writer = { writer: 'tester', clock: 0 };
  try {
    const a = addContactRecord(project, writer, 'ctPeople', { displayName: 'Alex', workEmail: 'PRIVATE-MAIL' });
    const b = addContactRecord(project, writer, 'ctPeople', { displayName: 'Alex', workPhone: 'PRIVATE-PHONE' });
    const departmentId = addContactRecord(project, writer, 'ctDepartments', { name: 'Sound' });
    const job = addContactRecord(project, writer, 'ctCrew', { personId: b, departmentId, job: 'Mixer' });
    project.getText(contactText(b)).insert(0, 'PRIVATE-NOTES');
    mergeContacts(project, writer, a, b);
    const graph = build({ project, base: { nodes: [], edges: [] }, documents: [], characters: [], locations: [] });
    const survivor = projectContacts(project).resolution.get(b);
    expect(graph.nodes.find(node => node.kind === 'crew')).toMatchObject({ recordId: job, label: 'Alex · Mixer · Sound' });
    expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'crew:' + job, target: 'contact-person:' + survivor }));
    expect(JSON.stringify(graph)).not.toMatch(/PRIVATE-(MAIL|PHONE|NOTES)/);
  } finally { project.destroy(); }
});
