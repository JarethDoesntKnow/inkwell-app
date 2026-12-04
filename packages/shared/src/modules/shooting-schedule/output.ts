import { publicFields } from '../../production/publicFields.js';
import { csvCell, isLocalTime, plainObject, resolveLocalTime } from '@inkwell/shared/kernel';
import { eighthsLabel } from '@inkwell/shared/modules/pagination';
import type { ScheduleBoard, ShootDay, ScheduleStrip } from './projection.js';

export const scheduleDate = (day: Pick<ShootDay, 'date'>) => day.date ?? 'Unscheduled date';
export const schedulePages = (eighths: number | null) => eighths === null ? 'Pages unavailable' : eighthsLabel(eighths);
export function scheduleStripName(strip: ScheduleStrip) {
  if (strip.kind === 'banner') return strip.label || strip.bannerKind || 'Banner';
  const saved = strip.review?.omitted ? strip.label || strip.review.heading : strip.review?.heading;
  const current = strip.scene?.snapshot;
  const heading = (current?.omitted ? saved : current?.heading) || saved || strip.label || 'Scene unavailable';
  return [current?.number ?? strip.review?.number, heading, strip.segmentLabel].filter(Boolean).join(' · ');
}
export const daySummary = (day: ShootDay) => {
  const t = day.totals;
  const pages = t.missingPages ? (t.eighths ? `${schedulePages(t.eighths)} known + ${t.missingPages} unavailable` : 'Pages unavailable') : schedulePages(t.eighths);
  return `${t.scenes} scene strips · ${pages} · ${t.minutes} min${t.missingMinutes ? ` + ${t.missingMinutes} unestimated` : ''} · ${t.cast.length} cast`;
};

export const allocationWarning = 'Allocations exceed scene pages';

export function scheduleDayFacts(day: ShootDay) {
  let generalCall = day.callError ? undefined : day.generalCall;
  if (generalCall?.fold && (!day.date || !day.timezone ||
    !resolveLocalTime(day.date, day.timezone, { ...generalCall, fold: null }).error)) {
    generalCall = { ...generalCall, fold: null };
  }
  let call = '';
  if (generalCall) {
    const { minute, dayOffset, fold } = generalCall;
    const time = [Math.floor(minute / 60), minute % 60].map(part => String(part).padStart(2, '0')).join(':');
    call = ['General call', time, dayOffset ? `day ${dayOffset > 0 ? '+' : ''}${dayOffset}` : '', fold ? `${fold} occurrence` : '']
      .filter(Boolean).join(' · ');
  }
  const warnings = [
    day.callError,
    day.strips.some(strip => strip.allocationExceeded) ? allocationWarning : undefined,
    day.primaryLocationId && !day.location ? 'Location removed — choose another' : undefined,
    day.notesOverLimit || day.strips.some(strip => strip.notesOverLimit) ? 'Schedule text is over the limit.' : undefined,
  ].filter((warning): warning is string => Boolean(warning));
  return { generalCall, call, summary: daySummary(day), warnings };
}

export function scheduleCsv(board: ScheduleBoard, summary = false, notes = false) {
  const headers = ['Schedule ID', 'Day ID', 'Day', 'Date', 'Unit', 'Timezone'];
  const cols = summary
    ? ['Scene strips', 'Known eighths', 'Pages', 'Pages unavailable', 'Minutes', 'Unestimated', 'Cast']
    : ['Kind', 'Script', 'Scene', 'Heading', 'Segment', 'Eighths', 'Pages', 'Minutes', 'Cast', 'Review status'];
  const rows: (string | number | null | undefined)[][] = [[
    ...headers, ...cols, ...(notes ? ['Notes'] : []), 'General call', 'Warnings', 'Day totals',
  ]];
  for (const day of board.days) {
    if (!day.live) continue;
    const facts = scheduleDayFacts(day);
    const base = [board.id, day.id, day.label, day.date, day.unit, day.timezone];
    const factsCells = [facts.call, facts.warnings.join(' · '), facts.summary];
    if (summary) {
      const t = day.totals;
      rows.push([...base, t.scenes, t.eighths, schedulePages(t.eighths), t.missingPages, t.minutes, t.missingMinutes,
        t.cast.map(c => c.name).join(', '), ...(notes ? [day.notes] : []), ...factsCells]);
    } else {
      if (!day.strips.some(row => row.status === 'active')) rows.push([...base, ...cols.map(() => ''), ...(notes ? [day.notes] : []), ...factsCells]);
      for (const row of day.strips) {
        if (row.status !== 'active') continue;
        rows.push([...base, row.kind, row.scene?.script, row.scene?.snapshot.number,
          row.kind === 'banner' ? scheduleStripName(row) : row.scene?.snapshot.heading, row.segmentLabel,
          row.eighths, row.kind === 'scene' ? schedulePages(row.eighths) : '', row.minutes,
          row.scene?.cast.map(c => c.name).join(', '), row.changes.join(', '), ...(notes ? [row.notes] : []), ...factsCells]);
      }
    }
  }
  return rows.map(row => row.map(cell => csvCell(cell ?? '')).join(',')).join('\r\n');
}

const stripShareFields = publicFields({
  id: '', kind: 'active strips', name: 'scene headings and numbers', script: 'script titles',
  eighths: 'page estimates', minutes: 'time estimates', cast: 'cast character names', changes: 'review status',
});
const dayShareFields = publicFields({
  id: '', label: 'shoot day labels', date: 'shoot day dates', timezone: 'timezones', unit: 'units',
  generalCall: 'general calls', call: '', totals: 'day totals', summary: '', warnings: 'schedule warnings', strips: stripShareFields,
});
export const scheduleShareFields = publicFields({ name: 'the schedule name', live: '', days: dayShareFields });

export function publicSchedule(board: ScheduleBoard) {
  return scheduleShareFields.pick({
    name: board.name, live: true as const,
    days: board.days.filter(day => day.live).map(day => dayShareFields.pick({
      id: day.id, label: day.label, date: day.date, timezone: day.timezone, unit: day.unit,
      ...scheduleDayFacts(day),
      totals: { ...day.totals, cast: day.totals.cast.map(member => member.name) },
      strips: day.strips.filter(row => row.status === 'active').map(row => stripShareFields.pick({
        id: row.id, kind: row.kind, name: scheduleStripName(row), script: row.scene?.script ?? '',
        eighths: row.eighths, minutes: row.minutes, cast: row.scene?.cast.map(member => member.name) ?? [], changes: row.changes,
      })),
    })),
  });
}
export type PublicSchedule = ReturnType<typeof publicSchedule>;

export function parsePublicSchedule(raw: unknown) {
  if (!plainObject(raw) || raw.live !== true || typeof raw.name !== 'string' || !Array.isArray(raw.days) ||
    raw.days.some(day => !plainObject(day) || !['id', 'label', 'unit', 'timezone', 'summary', 'call'].every(field => typeof day[field] === 'string') ||
      !Array.isArray(day.warnings) || day.warnings.some(warning => typeof warning !== 'string') ||
      (day.generalCall != null && !isLocalTime(day.generalCall)) ||
      (day.date !== null && typeof day.date !== 'string') || !Array.isArray(day.strips) ||
      day.strips.some(row => !plainObject(row) || !['id', 'name', 'script'].every(field => typeof row[field] === 'string') ||
        !Array.isArray(row.changes) || row.changes.some(change => typeof change !== 'string') ||
        !Array.isArray(row.cast) || row.cast.some(name => typeof name !== 'string') ||
        (row.eighths !== null && typeof row.eighths !== 'number')))) throw new Error('Invalid shared schedule.');
  return raw as PublicSchedule;
}
