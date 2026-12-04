import { boundedInteger, own, plainObject } from './registers.js';

export type LocalTime = { minute: number; dayOffset: number; fold: 'earlier' | 'later' | null };

export function isLocalTime(value: unknown): value is LocalTime {
  if (!plainObject(value) || Object.keys(value).length !== 3) return false;
  const fold = own(value, 'fold');
  return boundedInteger(own(value, 'minute'), 0, 1439) && boundedInteger(own(value, 'dayOffset'), -1, 7)
    && (fold === null || fold === 'earlier' || fold === 'later');
}

export function isLocalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().startsWith(value + 'T');
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let result = formatters.get(zone);
  if (!result) {
    result = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    if (formatters.size >= 256) formatters.clear();
    formatters.set(zone, result);
  }
  return result;
}

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length > 120 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) return false;
  try { formatter(zone); return true; } catch { return false; }
}

export function resolveLocalTime(date: string, zone: string, time: LocalTime) {
  const target = Date.parse(date + 'T00:00:00Z') + (time.dayOffset * 1440 + time.minute) * 60_000;
  const format = formatter(zone);
  const wall = (instant: number) => {
    const parts = new Map(format.formatToParts(instant).map(p => [p.type, p.value]));
    return Date.parse(`${parts.get('year')?.padStart(4, '0')}-${parts.get('month')}-${parts.get('day')}T${parts.get('hour')}:${parts.get('minute')}:${parts.get('second')}Z`);
  };
  const candidates = new Set<number>();
  for (const days of [-2, -1, 0, 1, 2]) {
    const sample = target + days * 86_400_000;
    const candidate = target - (wall(sample) - sample);
    if (Number.isFinite(candidate) && wall(candidate) === target) candidates.add(candidate);
  }
  const ordered = [...candidates].sort((a, b) => a - b);
  if (!ordered.length) return { error: 'This local time falls in a clock change gap.' } as const;
  if (ordered.length > 1 && time.fold === null) return { error: 'Choose the earlier or later occurrence of this local time.' } as const;
  return { instant: time.fold === 'later' ? ordered[ordered.length - 1] : ordered[0] } as const;
}
