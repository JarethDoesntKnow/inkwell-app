import { createElement } from 'react';
import { ContactRound } from 'lucide-react';
import { plainObject, productionId } from '@inkwell/shared/kernel';
import { projectContacts } from '@inkwell/shared/modules/contacts';
import type { ViewSpec, WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { openContacts, type ContactsPayload } from './navigation.js';

declare module '../../core/modules/api.js' {
  interface ViewPayloads {
    'contacts.directory': ContactsPayload;
    'contacts.person': ContactsPayload;
    'contacts.crew': ContactsPayload;
  }
  interface PanelPayloads { 'contacts.panel': null }
}

const view: Omit<ViewSpec<ContactsPayload>, 'id'> = {
  version: 1, scope: 'project', canSplit: true, label: 'Contacts', icon: 'users',
  parse(raw) {
    if (!plainObject(raw)) throw new Error('Invalid Contacts selection.');
    const { ref, characterId, action, historyDocId } = raw;
    if ((ref !== undefined && !productionId(ref)) || (characterId !== undefined && !productionId(characterId)) ||
      (historyDocId !== undefined && !productionId(historyDocId)) || (action !== undefined && action !== 'newPerson' && action !== 'assignCast' && action !== 'assignCrew')) {
      throw new Error('Invalid Contacts selection.');
    }
    return { ref, action, characterId, historyDocId };
  },
  defaultPayload: () => ({}),
  title: () => 'Contacts',
  load: () => import('./View.js'),
  loadHistory: () => import('./history.js'),
};
export const module: WebModule = {
  id: 'contacts',
  register(api) {
    api.modules.add({ id: 'contacts', label: 'Contacts' });
    api.views.add({ ...view, id: 'contacts.directory' });
    api.views.add({ ...view, id: 'contacts.person', label: 'Person' });
    api.views.add({ ...view, id: 'contacts.crew', label: 'Crew assignment' });
    api.panels.add({ id: 'contacts.panel', alias: 'contacts-panel', version: 1, label: 'Contacts',
      scope: 'project', side: 'left', icon: createElement(ContactRound, { size: 16 }),
      parse: () => null, load: () => import('./Panel.js') });
    for (const [action, name] of [
      ['open', 'Open Contacts'], ['newPerson', 'New person'], ['assignCast', 'Assign cast'], ['assignCrew', 'Assign crew'],
    ] as const) api.commands.add({
      id: 'contacts.' + action.toLowerCase(), alias: action === 'open' ? undefined : 'contacts.' + action, name, category: 'Contacts',
      when: ctx => !!ctx.projectId && (action === 'open' || ctx.canEdit),
      load: chunkLoader(() => import('./navigation.js'), mod => ({ run: () => mod.openContacts(action === 'open' ? {} : { action }) })),
    });
    api.actions.add({ id: 'contacts.character-action', slot: 'entity.character.actions', load: () => import('./CharacterAction.js') });
    api.actions.add({ id: 'contacts.recipient-picker', slot: 'callsheets.recipient-actions', load: () => import('./Recipient.js') });
    for (const [kind, label, singular] of [
      ['crew', 'Crew assignments', 'Crew assignment'], ['contact-person', 'People', 'Person'], ['contact-department', 'Departments', 'Department'],
    ]) api.graphKinds.add({ id: 'contacts.' + kind, alias: kind, label, singular, color: '#a47564', show: true, linkOrder: 11 });
    api.edgeKinds.add({ id: 'contacts.assignment' });
    api.graphContributors.add({ id: 'contacts.graph', order: 20, load: () => import('./graph.js') });
    api.entities.add({ id: 'contacts.person-entity', nodeKind: 'contact-person',
      title: (ref, doc) => doc ? projectContacts(doc).byPerson.get(ref.slice('contact-person:'.length))?.displayName ?? 'Person' : 'Person',
      open(node) { openContacts({ ref: node.recordId }, 'contacts.person'); return true; } });
    api.entities.add({ id: 'contacts.crew-entity', nodeKind: 'crew',
      title: () => 'Crew assignment',
      open(node) { openContacts({ ref: node.recordId }, 'contacts.crew'); return true; } });
    api.entities.add({ id: 'contacts.department-entity', nodeKind: 'contact-department',
      title: (ref, doc) => doc ? projectContacts(doc).byDepartment.get(ref.slice('contact-department:'.length))?.name ?? 'Department' : 'Department',
      open() { openContacts(); return true; } });
  },
};
