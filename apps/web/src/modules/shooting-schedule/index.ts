import { plainObject, productionId } from '@inkwell/shared/kernel';
import { field, parsePublicSchedule, readScheduleRegisters } from '@inkwell/shared/modules/shooting-schedule';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { activeScheduleAction, names, type Action } from './actions.js';
import { openSchedule } from './navigation.js';
import type { WebModule, ViewSpec } from '../../core/modules/api.js';

import type { SchedulePayload } from './types.js';
declare module '../../core/modules/api.js' {
  interface ViewPayloads { 'schedule.view': SchedulePayload; 'schedule.day': SchedulePayload }
  interface PanelPayloads { 'schedule.panel': null }
}

const parse = (raw: unknown): SchedulePayload => {
  if (!plainObject(raw)) throw new Error('Invalid schedule selection.');
  const { scheduleId, dayId, stripId, ref } = raw;
  if ([scheduleId, dayId, stripId, ref].some(value => value !== undefined && !productionId(value))) throw new Error('Invalid schedule selection.');
  return { scheduleId, dayId, stripId, ref } as SchedulePayload;
};

const view: Omit<ViewSpec<SchedulePayload>, 'id'> = {
  version: 1, label: 'Shooting Schedule', icon: 'clipboard', scope: 'project', canSplit: true,
  parse, defaultPayload: () => ({}),
  title(ctx) {
    const id = ctx.payload.ref ?? ctx.payload.scheduleId;
    if (!id || !ctx.projectDoc) return 'Shooting Schedule';
    const map = ctx.payload.ref ? 'scDays' : 'scSchedules';
    const index = readScheduleRegisters(ctx.projectDoc).maps.get(map)!;
    return field<string>(index, id, ctx.payload.ref ? 'label' : 'name') ?? 'Shooting Schedule';
  },
  load: () => import('./View.js'),
  loadHistory: () => import('./history.js'),
};

export const module: WebModule = {
  id: 'schedule', requires: ['breakdown', 'share', 'entities'],
  register(api) {
    api.modules.add({ id: 'schedule', label: 'Shooting Schedule' });
    api.views.add({ ...view, id: 'schedule.view' });
    api.views.add({ ...view, id: 'schedule.day', label: 'Shoot day' });
    api.panels.add({
      id: 'schedule.panel', alias: 'schedule-panel', label: 'Schedule', side: 'left', scope: 'project',
      version: 1, parse: () => null, load: () => import('./Panel.js'),
    });
    api.commands.add({
      id: 'schedule.open', name: 'Open Shooting Schedule', category: 'Schedule', when: ctx => !!ctx.projectId,
      load: chunkLoader(() => import('./commands.js'), mod => ({ run: () => mod.openSchedule() })),
    });
    for (const [action, name] of Object.entries(names) as [Action, string][]) {
      api.commands.add({
        id: 'schedule.' + action.toLowerCase(), alias: action === 'review' ? undefined : 'schedule.' + action, name, category: 'Schedule', opensModal: true,
        when: () => !!activeScheduleAction(action),
        load: async () => ({ run: () => activeScheduleAction(action)?.() }),
      });
    }
    api.shareRenderers.add({ id: 'schedule', parseData: parsePublicSchedule, load: () => import('./Shared.js') });
    api.graphKinds.add({ id: 'schedule.day-kind', alias: 'shoot-day', label: 'Shoot days', singular: 'Shoot day', color: '#b8783c', show: true, linkOrder: 8 });
    api.graphKinds.add({ id: 'schedule', label: 'Schedules', singular: 'Schedule', color: '#a07043', show: true, linkOrder: 9 });
    api.edgeKinds.add({ id: 'schedule.source-edge', alias: 'schedule-source' });
    api.graphContributors.add({ id: 'schedule.graph', load: () => import('./graph.js') });
    api.entities.add({
      id: 'schedule.entity', nodeKind: 'schedule',
      title: (ref, project) => project ? field<string>(readScheduleRegisters(project).maps.get('scSchedules')!, ref.slice('schedule:'.length), 'name') ?? 'Schedule' : 'Schedule',
      open(node) { openSchedule(node.recordId); return true; },
    });
    api.entities.add({
      id: 'schedule.day-entity', nodeKind: 'shoot-day',
      title: (ref, project) => project ? field<string>(readScheduleRegisters(project).maps.get('scDays')!, ref.slice('shoot-day:'.length), 'label') ?? 'Shoot day' : 'Shoot day',
      open(node) { openSchedule(undefined, node.recordId); return true; },
      load: () => import('./Entity.js'),
    });
  },
};
