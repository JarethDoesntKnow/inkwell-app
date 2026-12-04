import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'writing',
  register(api) {
    registerFlatPreferences(api, 'writing', { typewriter: false, showNotes: true });
    registerCommandGroup(api, [
      { id: 'writing.view-typewriter', alias: 'view:typewriter', name: 'Toggle typewriter mode', category: 'View', legacyOrder: 45, hotkey: 'Mod-Alt-t' },
      { id: 'writing.view-notes', alias: 'view:notes', name: 'Toggle synopses, notes & sections in script', category: 'View', legacyOrder: 48 },
      { id: 'writing.edit-find', alias: 'edit:find', name: 'Find', category: 'Edit', legacyOrder: 52, editorKey: 'Mod-f' },
      { id: 'writing.edit-replace', alias: 'edit:replace', name: 'Find and replace', category: 'Edit', legacyOrder: 53, editorKey: 'Mod-h' },
      { id: 'writing.edit-bold', alias: 'edit:bold', name: 'Bold', category: 'Edit', legacyOrder: 56, editorKey: 'Mod-b' },
      { id: 'writing.edit-italic', alias: 'edit:italic', name: 'Italic', category: 'Edit', legacyOrder: 57, editorKey: 'Mod-i' },
      { id: 'writing.edit-underline', alias: 'edit:underline', name: 'Underline', category: 'Edit', legacyOrder: 58, editorKey: 'Mod-u' },
      { id: 'writing.edit-next-element', alias: 'edit:next-element', name: 'Next element type (Tab)', category: 'Edit', legacyOrder: 59, editorKey: 'Tab' },
      { id: 'writing.edit-prev-element', alias: 'edit:prev-element', name: 'Previous element type (Shift+Tab)', category: 'Edit', legacyOrder: 60, editorKey: 'Shift-Tab' },
      { id: 'writing.edit-new-element', alias: 'edit:new-element', name: 'New element / smart Enter', category: 'Edit', legacyOrder: 61, editorKey: 'Enter' },
      { id: 'writing.edit-soft-break', alias: 'edit:soft-break', name: 'Line break inside element', category: 'Edit', legacyOrder: 62, editorKey: 'Shift-Enter' },
      { id: 'writing.edit-dual', alias: 'edit:dual', name: 'Toggle dual dialogue', category: 'Edit', legacyOrder: 63, hotkey: 'Mod-d' },
      { id: 'writing.edit-pagebreak', alias: 'edit:pagebreak', name: 'Insert page break', category: 'Edit', legacyOrder: 64, hotkey: 'Mod-Enter' },
      { id: 'writing.edit-av-row', alias: 'edit:av-row', name: 'Insert A/V row (video | audio)', category: 'Edit', legacyOrder: 65 },
      { id: 'writing.edit-columns', opensModal: true, alias: 'edit:columns', name: 'Insert multi-column row', category: 'Edit', legacyOrder: 66 },
    ], () => import('./commandActions.js'));
    api.status.add({
      id: 'writing.status', label: 'Element type', scope: 'document', placement: 'main', order: 10, quiet: true,
      load: () => import('./LineTypeStatus.js'),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyModals { find: { kind: 'find'; replace?: boolean } }
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    typewriter: boolean;
    showNotes: boolean;
  }
}
