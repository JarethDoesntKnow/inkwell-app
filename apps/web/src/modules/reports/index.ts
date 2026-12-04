import { createElement } from 'react';
import { BarChart3, SpellCheck2 } from 'lucide-react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule, ViewContext } from '../../core/modules/api.js';

const parse = () => ({});
const loadReports = () => import('./Reports.js');
const loadProductionReports = () => import('./Production-Reports.js');
const loadPanes = () => import('../../kernel/navigation/panes.js');

export const module: WebModule = {
  id: 'reports',
  register(api) {
    api.modules.add({ id: 'reports', label: 'Reports' });
    api.views.add({
      id: 'reports.overview', aliases: ['reports'], version: 1, label: 'Reports',
      icon: 'chart', scope: 'document', parse, defaultPayload: parse, title: () => 'Reports',
      load: chunkLoader(loadReports, ({ ReportsView }) => ({ default: ({ docId }: ViewContext<{}>) => createElement(ReportsView, { docId: docId! }) })),
    });
    api.views.add({
      id: 'reports.locations', aliases: ['locations'], version: 1, label: 'Locations',
      icon: 'map-pin', scope: 'document', parse, defaultPayload: parse, title: () => 'Locations',
      load: chunkLoader(loadReports, ({ LocationsView }) => ({ default: ({ docId }: ViewContext<{}>) => createElement(LocationsView, { docId: docId! }) })),
    });
    api.panels.add({
      id: 'reports.stats', alias: 'stats', version: 1, label: 'Statistics', scope: 'document',
      order: 30, icon: createElement(BarChart3, { size: 16 }), parse,
      useSidebarBoundary: true,
      // Keep the existing lazy sidebar chunk while it hosts the production panels.
      load: chunkLoader(loadProductionReports, ({ StatsPanelEntry }) => ({ default: StatsPanelEntry })),
    });
    api.panels.add({
      id: 'reports.checks', alias: 'checks', version: 1, label: 'Checks', scope: 'document',
      order: 70, icon: createElement(SpellCheck2, { size: 16 }), parse,
      useSidebarBoundary: true,
      load: chunkLoader(loadProductionReports, ({ ChecksPanelEntry }) => ({ default: ChecksPanelEntry })),
    });
    api.commands.add({
      id: 'reports.open', alias: 'view:reports', name: 'Open reports (statistics, locations, characters)', category: 'View',
      load: chunkLoader(loadPanes, ({ openView }) => ({ run: () => openView('reports') })),
    });
    api.commands.add({
      id: 'reports.open-locations', alias: 'view:locations', name: 'Open locations & scenes breakdown', category: 'View',
      load: chunkLoader(loadPanes, ({ openView }) => ({ run: () => openView('locations') })),
    });
    api.commands.add({
      id: 'reports.open-stats', alias: 'view:stats', name: 'Show statistics', category: 'View',
      load: chunkLoader(loadPanes, ({ openRight }) => ({ run: () => openRight('stats') })),
    });
    api.commands.add({
      id: 'reports.open-checks', alias: 'view:checks', name: 'Run format, tense & shortening checks', category: 'Tools',
      load: chunkLoader(loadPanes, ({ openRight }) => ({ run: () => openRight('checks') })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { reports: true; locations: true }
  interface LegacyRightPanelKinds { stats: true; checks: true }
}
