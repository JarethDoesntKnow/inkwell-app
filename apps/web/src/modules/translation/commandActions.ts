import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;

export const commands: Command[] = [
  { id: 'file:translate', name: 'AutoTranslate script…', category: 'File', run: () => docId() && s().set({ modal: { kind: 'translate', docId: docId()! } }) },
];
