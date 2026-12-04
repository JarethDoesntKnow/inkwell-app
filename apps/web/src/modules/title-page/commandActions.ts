import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;

export const commands: Command[] = [
  { id: 'file:titlepage', name: 'Edit title page', category: 'File', run: () => docId() && s().set({ modal: { kind: 'titlepage', docId: docId()! } }) },
];
