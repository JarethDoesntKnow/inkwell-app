import { openView } from '../../core/modules/navigation.js';

export function openSchedule(scheduleId?: string, dayId?: string) {
  openView(dayId ? { kind: 'schedule.day', payload: { scheduleId, dayId, ref: dayId } } :
    { kind: 'schedule.view', payload: { scheduleId } });
}
