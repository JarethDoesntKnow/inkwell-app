import { onLostOfflineEdits } from '../kernel/sync/connections.js';
import { installDocumentPresentation } from '../kernel/document/presentation.js';
import { layoutFor } from '#modules/pagination';
import { resolveFormat } from '@inkwell/shared/modules/formatting';
import { sceneMutations } from './sceneMutations.js';
import { installSceneMutations } from '../kernel/document/mutations.js';
import { settingsModule } from './settingsModule.js';
import { installWebModules } from '../core/modules/current.js';
import { hydratePreferences, useStore } from '../lib/store.js';
import { installSharedModules } from '@inkwell/shared/modules';
import { createWebModules } from '../core/modules/registry.js';
import { webModules } from './modules.generated.js';

installSharedModules();
export const modules = createWebModules([settingsModule, ...webModules]);

installWebModules(modules);
hydratePreferences();
installSceneMutations(sceneMutations);
installDocumentPresentation({
  lineTypes(meta) {
    const format = resolveFormat(meta);
    return format.order.map(type => [type, format.elements[type].label]);
  },
  revisionLayout: layoutFor,
});
const offlineEditMessages = {
  replacement: 'Your offline edits were not saved because this document was restored or reimported.',
  access: 'Your offline edits were not saved because your access changed.',
  'document-deleted': 'Your offline edits were not saved because the document was deleted.',
};
onLostOfflineEdits(reason => useStore.getState().toast(offlineEditMessages[reason], 'error'));
