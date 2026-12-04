import { createElement as icon } from 'react';
import { Package } from 'lucide-react';
import { elementGraphKind, breakdownEdgeKind } from './graphKinds.js';
import { elementEntity } from './graphDescriptors.js';
import { parseSharedBreakdown } from './sharedData.js';
import { hasPendingTagBubble, subscribeTagBubbleRequest } from './tagBubbleRequest.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

const loadCommands = () => import('./commands.js');

export const module: WebModule = {
  id: 'breakdown', requires: ['entities', 'share'],
  register(api) {
    api.shareRenderers.add({ id: 'breakdown', parseData: parseSharedBreakdown, load: () => import('./SharedSheets.js') });
    api.databaseTabs.add({ id: 'breakdown.elements', label: 'Props & elements', icon: icon(Package, { size: 11 }),
      order: 30, keepMounted: true, load: () => import('./ElementsDatabase.js') });
    api.taggerSections.add({ id: 'breakdown.tags', label: 'Tagger', scope: 'document', load: () => import('./TaggerSection.js') });
    api.editorOverlays.add({ id: 'breakdown.tag-bubble',
      visible: (ctx, preference) => ctx.canEdit && preference('breakdown.mode'),
      // A saved preference can load the tagger before the user selects anything.
      focusLoading: { subscribe: subscribeTagBubbleRequest, requested: ctx => hasPendingTagBubble(ctx.view) },
      load: chunkLoader(() => import('./TagBubble.js'), ({ TagBubble }) => ({ default: TagBubble })) });
    api.editorOverlays.add({ id: 'breakdown.tag-menu',
      visible: (ctx) => ctx.canEdit,
      load: () => import('./TagMenuOverlay.js') });
    api.actions.add({ id: 'breakdown.toolbar-tag', slot: 'editor.toolbar', load: () => import('./ToolbarTag.js') });
    api.projectEffects.add({ id: 'breakdown.baseline', load: () => import('./BaselineEffect.js') });
    api.graphKinds.add(elementGraphKind);
    api.edgeKinds.add(breakdownEdgeKind);
    api.graphContributors.add({ id: 'breakdown.graph', load: () => import('./graph.js') });
    api.entities.add(elementEntity);
    api.actions.add({ id: 'breakdown.reports', slot: 'reports.tabs', load: () => import('./ReportAction.js') });
    api.prefs.add({ id: 'breakdown.mode', version: 1, defaultValue: false, legacyKey: 'breakdownMode', parse(raw: unknown) { if (typeof raw !== 'boolean') throw new Error('Expected boolean'); return raw; } });
    api.status.add({ id: 'breakdown.mode-status', label: 'Breakdown mode', scope: 'project', load: () => import('./StatusEntry.js') });
    api.views.add({ id: 'breakdown.sheet', aliases: ['breakdown'], version: 1,
      label: 'Breakdown', icon: 'clipboard', scope: 'document',
      defaultPayload: tab => ({ docId: tab.docId ?? '' }),
      parse(raw: unknown) { const p = raw as { docId?: unknown }; if (!p || typeof p.docId !== 'string') throw new Error('Invalid view payload'); return { docId: p.docId }; },
      title: () => 'Breakdown',
      load: () => import('./ViewEntry.js'), loadHistory: () => import('./HistoryEntry.js'),
    });
    api.modules.add({ id: 'breakdown', label: 'Breakdown' });
    api.commands.add({ id: 'breakdown.open', alias: 'view:breakdown', name: 'Open production breakdown (props, wardrobe, cast per scene)', category: 'View', hotkey: 'Mod-Alt-k', load: chunkLoader(loadCommands, m => m.commands.find(c => c.id === 'view:breakdown')!) });
    api.commands.add({ id: 'breakdown:mode', when: ctx => ctx.canEdit, name: 'Toggle breakdown mode (tag cast, props, wardrobe… in the script)', category: 'Breakdown', load: chunkLoader(loadCommands, m => m.commands.find(c => c.id === 'breakdown:mode')!) });
    api.commands.add({ id: 'breakdown:tag', when: ctx => ctx.canEdit, name: 'Tag selection as a breakdown element', category: 'Breakdown', hotkey: 'Mod-Shift-g', load: chunkLoader(loadCommands, m => m.commands.find(c => c.id === 'breakdown:tag')!) });
    api.commands.add({ id: 'breakdown.tags', opensModal: true, alias: 'edit:tag', name: 'Tag selection…', category: 'Tagger', hotkey: 'Mod-Alt-g', load: chunkLoader(loadCommands, m => m.commands.find(c => c.id === 'edit:tag')!) });
  },
};
