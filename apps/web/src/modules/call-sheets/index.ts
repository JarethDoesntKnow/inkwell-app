import { createElement } from 'react';
import { ClipboardList } from 'lucide-react';
import { plainObject, productionId } from '@inkwell/shared/kernel';
import { field, readCallSheetRegisters } from '@inkwell/shared/modules/call-sheets';
import type { WebModule, ViewSpec } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { findLeaf, useStore } from '../../lib/store.js';
import { openSheet, type SheetPayload } from './navigation.js';

declare module '../../core/modules/api.js' {
  interface ViewPayloads { 'callsheets.sheet': SheetPayload; 'callsheets.release': SheetPayload }
  interface PanelPayloads { 'callsheets.panel': null }
}

const view: Omit<ViewSpec<SheetPayload>, 'id'> = {
  version: 1, scope: 'project', canSplit: true, label: 'Call Sheets', icon: 'clipboard',
  parse(raw) {
    if (!plainObject(raw)) throw new Error('Invalid call sheet selection.');
    const { sheetId, releaseId } = raw;
    if ((sheetId !== undefined && !productionId(sheetId)) || (releaseId !== undefined && !productionId(releaseId))) throw new Error('Invalid call sheet selection.');
    return { sheetId, releaseId };
  },
  defaultPayload: () => ({}),
  title({ projectDoc, payload }) {
    const title = projectDoc && payload.sheetId
      ? field<string>(readCallSheetRegisters(projectDoc).maps.get('csSheets')!, payload.sheetId, 'title') : undefined;
    return title ? (payload.releaseId ? title + ' · Release' : title) : 'Call Sheets';
  },
  load: () => import('./View.js'),
};

export const module: WebModule = {
  id: 'callsheets', requires: ['schedule'],
  register(api) {
    api.modules.add({ id: 'callsheets', label: 'Call Sheets' });
    api.views.add({ ...view, id: 'callsheets.sheet', loadHistory: () => import('./history.js') });
    api.views.add({ ...view, id: 'callsheets.release', label: 'Call sheet release' });
    api.panels.add({ id: 'callsheets.panel', alias: 'callsheets-panel', version: 1, label: 'Call Sheets',
      scope: 'project', side: 'left', order: 10, icon: createElement(ClipboardList, { size: 16 }),
      parse: () => null, load: () => import('./Panel.js') });
    api.actions.add({ id: 'callsheets.day-action', slot: 'schedule.day-actions', load: () => import('./Doorway.js') });
    api.commands.add({ id: 'callsheets.open', name: 'Open Call Sheets', category: 'Call Sheets',
      when: ctx => !!ctx.projectId, load: async () => ({ run: () => openSheet() }) });
    api.commands.add({ id: 'callsheets.fromday', alias: 'callsheets.fromDay', name: 'Create call sheet from day', category: 'Call Sheets',
      when: ctx => ctx.canEdit && ctx.activeTab?.kind === 'schedule.day',
      load: chunkLoader(() => import('./Doorway.js'), mod => ({ run: () => {
        const payload = currentPayload();
        if (plainObject(payload) && productionId(payload.dayId)) mod.createFromOpenDay(payload.dayId);
      } })) });
    for (const [id, alias, name] of [
      ['previewrecipient', 'callsheets.previewRecipient', 'Preview call sheet recipient'],
      ['publish', undefined, 'Publish call sheet'],
    ] as const) api.commands.add({
      id: 'callsheets.' + id, alias, name, category: 'Call Sheets',
      when: ctx => ctx.activeTab?.kind === 'callsheets.sheet' && (id !== 'publish' || ctx.canEdit),
      opensModal: id === 'publish',
      load: chunkLoader(() => import('./View.js'), mod => ({ run: () => mod.runSheetCommand(id) })),
    });
    api.publicPages.add({ id: 'callsheets.public', path: '/call-sheet/:token', parseParams: ({ token }) => ({ token }), load: () => import('./PublicPage.js') });
    api.graphKinds.add({ id: 'callsheets', alias: 'call-sheet', label: 'Call sheets', singular: 'Call sheet',
      color: '#568378', show: true, linkOrder: 10 });
    api.edgeKinds.add({ id: 'callsheets.source', alias: 'call-sheet-source' });
    api.graphContributors.add({ id: 'callsheets.graph', order: 10, load: () => import('./graph.js') });
    api.entities.add({ id: 'callsheets.entity', nodeKind: 'call-sheet',
      title: (ref, project) => project ? field<string>(readCallSheetRegisters(project).maps.get('csSheets')!, ref.slice('call-sheet:'.length), 'title') ?? 'Call sheet' : 'Call sheet',
      open(node) { openSheet(node.recordId); return true; },
    });
  },
};


function currentPayload() {
  const state = useStore.getState();
  const leaf = findLeaf(state.layout, state.activeLeaf);
  return leaf?.tabs.find(tab => tab.id === leaf.active)?.payload;
}

export type { RecipientActionContext } from './recipient.js';
