import type { ModuleDefinition } from '@inkwell/shared/extensions';
import type { SharedModules } from '../../extensions/sharedModules.js';

import { collectSchedule, parseSchedule, restoreSchedule } from './portable.js';
import { scheduleScopes } from './scopes.js';

export const module: ModuleDefinition<SharedModules> = {
  id: 'schedule',
  requires: ['breakdown'],
  register(api) {
    api.add('schedule', { id: 'schedule', label: 'Shooting Schedule' });
    api.projectScopes.add('schedule', { id: 'schedule.scopes', scopes: scheduleScopes });
    api.metadata.add('schedule', { id: 'schedule.metadata', carried: ['schedule'], retainedPrefixes: [] });
    api.portable.add('schedule', {
      id: 'schedule.entries', metaKey: 'schedule', xmlKey: 'InkwellSchedule', version: 1,
      collect: ctx => collectSchedule(ctx.project, ctx),
      parse(raw) {
        const value = parseSchedule(raw);
        if (value.docId === null) throw new Error('Expected a script-scoped Shooting Schedule.');
        return value;
      },
      restore: (ctx, value, mode) => restoreSchedule(ctx, value as ReturnType<typeof parseSchedule>, mode),
    });
  },
};

export { scheduleMaps, scheduleSchema, readScheduleRegisters, scheduleNoteRoot, parseScheduleNote, field,
  isSceneRef, type BannerKind, type Placement, type SceneRef, type ScheduleMap } from './schema.js';
export { projectSchedule, scheduleLocations, sceneRefKey, summarizeDay, type ScheduleBoard, type ScheduleCast,
  type ScheduleProjection, type ScheduleScene, type ScheduleSource, type ScheduleStrip, type ShootDay, type StripStatus } from './projection.js';
export { addScheduleBanner, addScheduleScene, createSchedule, createShootDay, editSchedule, moveScheduleStrips,
  moveShootDay, reviewScheduleStrips, setScheduleScripts, validateDayCall, currentDayOrder, respaceShootDay } from './edits.js';
export { collectSchedule, duplicateSchedule, parseSchedule, restoreSchedule, restoreScheduleArchive, scheduleProvenance, type PortableSchedule } from './portable.js';
export { allocationWarning, daySummary, scheduleDayFacts, parsePublicSchedule, publicSchedule, scheduleShareFields, scheduleCsv, scheduleDate, schedulePages, scheduleStripName, type PublicSchedule } from './output.js';
export { schedulePdf } from './pdf.js';
export { sceneSources } from './projection.js';
export { isSnapshot, isPlacement } from './schema.js';
