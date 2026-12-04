import { openTagPicker } from '#modules/tagging-filters';
import { useStore } from '../../lib/store.js';
import { canEdit } from '../../kernel/editor/activeScript.js';
import { openView, openRight } from '../../kernel/navigation/panes.js';
import { openTagBubble } from './tagActions.js';
const s = useStore.getState;
const view = () => s().activeView;
export const commands = [
{ id: 'view:breakdown', name: 'Open production breakdown (props, wardrobe, cast per scene)', category: 'View', hotkey: 'Mod-Alt-k', run: () => openView('breakdown') },
{ id: 'breakdown:mode', name: 'Toggle breakdown mode (tag cast, props, wardrobe… in the script)', category: 'Breakdown', when: canEdit, run: () => { const on = !s().prefs.extensions['breakdown.mode']?.value; s().setPrefs({ extensions: { ...s().prefs.extensions, 'breakdown.mode': { version: 1, value: on } } }); s().toast(on ? 'Breakdown mode is on: select words in the script to tag them.' : 'Breakdown mode is off.', 'info'); } },
{ id: 'breakdown:tag', name: 'Tag selection as a breakdown element', category: 'Breakdown', hotkey: 'Mod-Shift-g', when: canEdit, run: () => openTagBubble(view()) },
{ id: 'edit:tag', name: 'Tag selection…', category: 'Tagger', hotkey: 'Mod-Alt-g', run: openTagPicker }
];
