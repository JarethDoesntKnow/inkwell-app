import type { Command } from '../../core/modules/api.js';
import { api } from '../../lib/api.js';
import { currentLine } from '../../kernel/editor/lines.js';
import { prompt } from '../../kernel/ui/prompt.js';
import { openView, openRight } from '../../kernel/navigation/panes.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;
const view = () => useStore.getState().activeView;

export const commands: Command[] = [
  { id: 'file:snapshot', name: 'Save named draft (snapshot)', category: 'File', hotkey: 'Mod-Alt-s', run: () => prompt('Save draft', 'Draft name', `Draft ${new Date().toLocaleDateString()}`, async (n) => { await api(`docs/${docId()}/snapshots`, { body: { name: n } }); s().toast('Draft saved.', 'success'); }) },
  { id: 'view:history', name: 'Browse history / compare versions', category: 'View', run: () => openView('history') },
  { id: 'view:timeline', name: 'Show history timeline', category: 'View', run: () => openRight('history') },
  { id: 'edit:line-versions', name: 'Revert line to a previous draft…', category: 'Edit', run: () => { const v = view(); const l = v && currentLine(v.state); if (l && docId()) s().set({ modal: { kind: 'lineversions', docId: docId()!, lineId: l.node.attrs.id } }); } },
];
