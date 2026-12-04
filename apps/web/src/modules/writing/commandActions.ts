import type { Command } from '../../core/modules/api.js';
import { toggleDualDialogue, insertColumns, toggleMarkCmd, enterCommand, tabCommand } from './public.js';
import { resolveFormat } from '@inkwell/shared/modules/formatting';
import { activeMeta, runEditorCommand as run } from '../../kernel/editor/activeScript.js';
import { prompt } from '../../kernel/ui/prompt.js';
import { insertPageBreak } from './pageBreak.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'view:typewriter', name: 'Toggle typewriter mode', category: 'View', hotkey: 'Mod-Alt-t', run: () => s().setPrefs({ typewriter: !s().prefs.typewriter }) },
  { id: 'view:notes', name: 'Toggle synopses, notes & sections in script', category: 'View', run: () => s().setPrefs({ showNotes: !s().prefs.showNotes }) },
  { id: 'edit:find', name: 'Find', category: 'Edit', editorKey: 'Mod-f', run: () => window.dispatchEvent(new CustomEvent('inkwell:find', { detail: 'find' })) },
  { id: 'edit:replace', name: 'Find and replace', category: 'Edit', editorKey: 'Mod-h', run: () => window.dispatchEvent(new CustomEvent('inkwell:find', { detail: 'replace' })) },
  { id: 'edit:bold', name: 'Bold', category: 'Edit', editorKey: 'Mod-b', run: () => run(toggleMarkCmd('bold')) },
  { id: 'edit:italic', name: 'Italic', category: 'Edit', editorKey: 'Mod-i', run: () => run(toggleMarkCmd('italic')) },
  { id: 'edit:underline', name: 'Underline', category: 'Edit', editorKey: 'Mod-u', run: () => run(toggleMarkCmd('underline')) },
  { id: 'edit:next-element', name: 'Next element type (Tab)', category: 'Edit', editorKey: 'Tab', run: () => run(tabCommand(() => resolveFormat(activeMeta() || undefined))) },
  { id: 'edit:prev-element', name: 'Previous element type (Shift+Tab)', category: 'Edit', editorKey: 'Shift-Tab', run: () => run(tabCommand(() => resolveFormat(activeMeta() || undefined), true)) },
  { id: 'edit:new-element', name: 'New element / smart Enter', category: 'Edit', editorKey: 'Enter', run: () => run(enterCommand(() => resolveFormat(activeMeta() || undefined))) },
  { id: 'edit:soft-break', name: 'Line break inside element', category: 'Edit', editorKey: 'Shift-Enter', run: () => run((st, d) => { d?.(st.tr.insertText('\n')); return true; }) },
  { id: 'edit:dual', name: 'Toggle dual dialogue', category: 'Edit', hotkey: 'Mod-d', run: () => run(toggleDualDialogue) },
  { id: 'edit:pagebreak', name: 'Insert page break', category: 'Edit', hotkey: 'Mod-Enter', run: insertPageBreak },
  { id: 'edit:av-row', name: 'Insert A/V row (video | audio)', category: 'Edit', run: () => run(insertColumns('av')) },
  { id: 'edit:columns', name: 'Insert multi-column row', category: 'Edit', run: () => prompt('Insert columns', 'Number of columns', '2', (n) => run(insertColumns('multi', Math.max(2, Math.min(4, Number(n) || 2))))) },
];
