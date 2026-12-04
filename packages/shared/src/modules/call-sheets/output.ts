import { csvCell, publicFields, resolveLocalTime, type LocalTime } from '@inkwell/shared/kernel';
import { schedulePages } from '@inkwell/shared/modules/shooting-schedule';
import { timeFields, type DaySource, type RecipientTimes } from './schema.js';
import type { CallSheet } from './projection.js';

const recipientFields = publicFields({
  name: "the recipient's name", roles: "the recipient's roles", calls: "the recipient's times",
  instructions: "the recipient's instructions",
});
const locationFields = publicFields({ kind: '', label: 'operational locations', address: '', directions: '', phone: '' });
const contactFields = publicFields({ label: 'approved production contacts', phone: '', email: '' });
const weatherFields = publicFields({
  summary: 'weather', forecastDate: '', timezone: '', fetchedAt: '', lowC: '', highC: '',
  precipProbability: '', windKph: '', attribution: '', stale: '',
});
const baseLabels = {
  title: 'the sheet title', revision: 'the release number', date: 'the shoot date', timezone: 'the timezone', unit: 'the unit',
  dayLabel: 'the shoot day', scenes: 'the schedule summary', pageTotal: '', generalCall: 'the general call',
  locations: locationFields, weather: weatherFields, contacts: contactFields, notices: 'notices', warnings: 'public warnings',
};
export const generalCallSheetFields = publicFields(baseLabels);
export const recipientCallSheetFields = publicFields({ ...baseLabels, recipient: recipientFields });

export function formatSheetTime(time: LocalTime | null, source?: Pick<DaySource, 'date' | 'timezone'>) {
  if (!time) return 'Not set';
  const value = [Math.floor(time.minute / 60), time.minute % 60].map(n => String(n).padStart(2, '0')).join(':');
  const choice = source?.date ? resolveLocalTime(source.date, source.timezone, { ...time, fold: null }).error : undefined;
  const label = time.fold && (!source || choice?.includes('occurrence')) ? `${time.fold} occurrence` : '';
  const issue = choice && (!time.fold || !choice.includes('occurrence')) ? choice : '';
  return [value, time.dayOffset ? `day ${time.dayOffset > 0 ? '+' : ''}${time.dayOffset}` : '', label, issue]
    .filter(Boolean).join(' · ');
}
function calls(row: RecipientTimes, general: LocalTime | null, source: DaySource) {
  return Object.fromEntries(timeFields.map(key => [
    key, key === 'call' && !row.call ? `${formatSheetTime(general, source)} (general call)` : formatSheetTime(row[key], source),
  ])) as Record<typeof timeFields[number], string>;
}

export function publicCallSheet(sheet: CallSheet, revision: number | null, recipientId: string | null) {
  const source = sheet.source;
  const total = source.scenes.reduce((sum, scene) => sum + (scene.eighths ?? 0), 0);
  const pageTotal = source.scenes.some(scene => scene.eighths === null) ? `${schedulePages(total)} known · some pages unavailable` : schedulePages(total);
  const set = source.primaryLocation;
  const weather = sheet.weatherMode === 'unavailable' ? null : sheet.weather;
  const base = generalCallSheetFields.pick({
    title: sheet.title, revision, date: source.date, timezone: source.timezone, unit: source.unit, dayLabel: source.dayLabel,
    scenes: source.scenes.map(({ number, heading, eighths }) => ({ number, heading, pages: schedulePages(eighths) })),
    pageTotal, generalCall: formatSheetTime(sheet.generalCall, source),
    locations: [
      ...(set ? [{ kind: 'set', label: set.name, address: set.address, directions: '', phone: '' }] : []),
      ...sheet.locations.map(row => locationFields.pick(row)),
    ],
    weather: weather ? weatherFields.pick({ ...weather,
      stale: weather.stale || sheet.warnings.includes('Review stale or mismatched weather.') }) : null,
    contacts: sheet.publicContacts.filter(row => row.approved).map(row => contactFields.pick(row)),
    notices: sheet.notices,
    warnings: sheet.warnings.filter(warning => [
      'Set the shoot date.', 'Set the general call.', 'Review the general call time.', 'Enter the set address.',
      'Weather unavailable.', 'Review stale or mismatched weather.', 'Some source scripts are unavailable.',
    ].includes(warning)),
  });
  if (recipientId === null) return base as typeof base & { recipient?: never };
  const row = sheet.recipients.find(row => row.id === recipientId);
  if (!row) return null;
  return recipientCallSheetFields.pick({
    ...base,
    recipient: recipientFields.pick({
      name: row.displayName || 'Casting not assigned',
      roles: Array.from(new Set([row.job, ...sheet.source.cast.filter(member =>
        member.characterId && row.characterIds.includes(member.characterId)).map(member => member.name), row.department].filter(Boolean))),
      calls: calls(row, sheet.generalCall, sheet.source), instructions: row.instructions,
    }),
  });
}

export type PublicCallSheet = NonNullable<ReturnType<typeof publicCallSheet>>;

export function callSheetLines(view: PublicCallSheet) {
  return [
    [view.dayLabel, view.date ?? 'Date not set', view.timezone, view.unit].filter(Boolean).join(' · '),
    `General call ${view.generalCall}`, `${view.scenes.length} scenes · ${view.pageTotal}`,
    ...view.scenes.map(scene => [scene.number, scene.heading, scene.pages].filter(Boolean).join(' · ')),
    ...view.locations.map(row => [row.kind, row.label, row.address, row.directions, row.phone].filter(Boolean).join(' · ')),
    ...view.contacts.map(row => [row.label, row.phone, row.email].filter(Boolean).join(' · ')),
    ...(view.weather ? [
      [view.weather.summary, view.weather.forecastDate, view.weather.timezone, view.weather.attribution,
        view.weather.stale ? 'Stale forecast' : '', view.weather.fetchedAt].filter(Boolean).join(' · '),
      [view.weather.lowC === null ? '' : `Low ${view.weather.lowC} °C`, view.weather.highC === null ? '' : `High ${view.weather.highC} °C`,
        view.weather.precipProbability === null ? '' : `Precipitation ${Math.round(view.weather.precipProbability * 100)}%`,
        view.weather.windKph === null ? '' : `Wind ${view.weather.windKph} km/h`].filter(Boolean).join(' · '),
    ] : []),
    ...view.warnings,
    view.notices,
    ...(view.recipient ? [
      view.recipient.name, view.recipient.roles.join(' · '),
      ...timeFields.map(field => `${field[0].toUpperCase() + field.slice(1)} ${view.recipient.calls[field]}`),
      view.recipient.instructions,
    ] : []),
  ].filter(Boolean);
}

export function memberRoster(sheet: CallSheet) {
  return sheet.recipients.flatMap(row => [
    [row.displayName, row.department, row.job, row.phone, row.email].filter(Boolean).join(' · '),
    ...Object.entries(calls(row, sheet.generalCall, sheet.source)).map(([key, value]) => `${key} ${value}`),
    row.instructions,
  ]).filter(Boolean);
}

export function callSheetCsv(sheet: CallSheet, format: 'recipients' | 'locations', personal = false) {
  const shared = publicCallSheet(sheet, null, null)!;
  const context = [shared.date, shared.timezone, shared.generalCall, sheet.warnings.join(' · ')];
  const rows = format === 'locations'
    ? [['Kind', 'Label', 'Address', 'Directions', 'Operational phone'], ...shared.locations.map(row => [
      row.kind, row.label, row.address, row.directions, row.phone,
    ])]
    : [['Name', 'Department', 'Job', ...timeFields, ...(personal ? ['Phone', 'Email'] : [])], ...sheet.recipients.map(row => [
      row.displayName, row.department, row.job, ...Object.values(calls(row, sheet.generalCall, sheet.source)), ...(personal ? [row.phone, row.email] : []),
    ])];
  const [headers, ...data] = rows;
  return [[...headers, 'Date', 'Timezone', 'General call', 'Warnings'], ...data.map(row => [...row, ...context])]
    .map(row => row.map(value => csvCell(value ?? '')).join(',')).join('\r\n');
}
