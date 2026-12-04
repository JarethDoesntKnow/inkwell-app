import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;

export const commands: Command[] = [
  { id: 'file:format', name: 'Document format: template, margins, custom line types…', category: 'Format', run: () => docId() && s().set({ modal: { kind: 'format', docId: docId()! } }) },
  { id: 'view:ruler', name: 'Toggle margin ruler', category: 'View', run: () => s().setPrefs({ showRuler: !s().prefs.showRuler }) },
  { id: 'tool:language', name: 'Set document language…', category: 'Format', run: () => docId() && s().set({ modal: { kind: 'format', docId: docId()! } }) },
];
