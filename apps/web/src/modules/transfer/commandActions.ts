import type { Command } from '../../core/modules/api.js';
import { allLeaves, useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'file:import', name: 'Import a file (Fountain, FDX, PDF, DOCX…)', category: 'File', run: () => window.dispatchEvent(new CustomEvent('inkwell:import')) },
  { id: 'file:export', name: 'Export / print…', category: 'File', hotkey: 'Mod-Alt-e', run: () => {
    // the active print preview's settings (range, watermark…) carry into the dialog
    const state = s();
    const leaf = allLeaves(state.layout).find((item) => item.id === state.activeLeaf);
    const tab = leaf?.tabs.find((item) => item.id === leaf.active);
    const id = tab?.docId || state.activeDocId;
    if (id) state.set({ modal: { kind: 'export', docId: id, pdfSettings: tab?.pdfSettings } });
  } },
];
