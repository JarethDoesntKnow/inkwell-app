import { useStore } from '../../lib/store.js';
import { openView } from '../../core/modules/navigation.js';

export type ContactsPayload = {
  ref?: string;
  historyDocId?: string;
  action?: 'newPerson' | 'assignCast' | 'assignCrew';
  characterId?: string;
};
export function openContacts(payload: ContactsPayload = {}, kind: 'contacts.directory' | 'contacts.person' | 'contacts.crew' = 'contacts.directory') {
  const historyDocId = payload.historyDocId ?? useStore.getState().activeDocId ?? undefined;
  openView({ kind, payload: { ...payload, historyDocId } });
}
