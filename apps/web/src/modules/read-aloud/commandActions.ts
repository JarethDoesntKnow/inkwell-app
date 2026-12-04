import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;

export const commands: Command[] = [
  { id: 'tool:readaloud', name: 'ReadAloud: play from cursor', category: 'Tools', hotkey: 'Mod-Alt-r', run: () => docId() && s().set({ modal: { kind: 'readaloud', docId: docId()! } }) },
];
