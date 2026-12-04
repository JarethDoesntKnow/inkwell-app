import { useStore } from '../../lib/store.js';
import { canEdit } from '../../kernel/editor/activeScript.js';
import { openView, openRight } from '../../kernel/navigation/panes.js';
const s = useStore.getState;
const view = () => s().activeView;
export const commands = [
{ id: 'view:links', name: 'Show links and backlinks', category: 'View', run: () => openRight('links') }
];
