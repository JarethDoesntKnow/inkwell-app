import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { History } from 'lucide-react';
import { createElement } from 'react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

const loadPublic = () => import('./public.js');

export const module: WebModule = {
  id: 'history',
  register(api) {
    registerFlatPreferences(api, 'history', { autosaveSnapshotsMinutes: 30 });
    registerCommandGroup(api, [
      { id: 'history.file-snapshot', opensModal: true, alias: 'file:snapshot', name: 'Save named draft (snapshot)', category: 'File', legacyOrder: 26, hotkey: 'Mod-Alt-s' },
      { id: 'history.view-history', alias: 'view:history', name: 'Browse history / compare versions', category: 'View', legacyOrder: 36 },
      { id: 'history.view-timeline', alias: 'view:timeline', name: 'Show history timeline', category: 'View', legacyOrder: 41 },
      { id: 'history.edit-line-versions', opensModal: true, alias: 'edit:line-versions', name: 'Revert line to a previous draft…', category: 'Edit', legacyOrder: 72 },
    ], () => import('./commandActions.js'));
    api.modals.add({
      id: 'history.line-versions', alias: 'lineversions', version: 1, useShellBoundary: true,
      parse(raw: unknown) {
        const value = raw as { docId?: unknown; lineId?: unknown } | null;
        if (typeof value?.docId !== 'string' || typeof value?.lineId !== 'string') throw new Error('Invalid lineversions payload');
        return { docId: value.docId, lineId: value.lineId };
      },
      load: chunkLoader(
        () => import('./lineVersions.js'),
        ({ LineVersionsModal }) => ({ default: ({ value, onClose }) => createElement(LineVersionsModal, { ...value, onClose }) }),
      ),
    });
    api.panels.add({
      id: 'history.history', alias: 'history', label: 'History', scope: 'document',
      order: 40, icon: createElement(History, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(loadPublic, ({ HistoryPanel }) => ({ default: ({ docId }) => createElement(HistoryPanel, { docId: docId! }) })),
    });
    api.views.add(legacyView('history.view', 'history', 'History', 'history', 'document',
      chunkLoader(loadPublic, ({ HistoryView }) => ({ default: ({ docId }) => createElement(HistoryView, { docId: docId! }) }))));
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { history: true }
  interface LegacyRightPanelKinds { history: true }
  interface LegacyModals { lineversions: { kind: 'lineversions'; docId: string; lineId: string } }
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    autosaveSnapshotsMinutes: number;
  }
}
