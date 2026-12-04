/**
 * One CSV cell, for every CSV the app writes. Text that starts like a formula
 * (= + - @, tab, carriage return) is prefixed with an apostrophe so a
 * spreadsheet shows it as text instead of running it; quotes, commas and line
 * breaks are quoted.
 */
export function csvCell(v: string | number | undefined | null): string {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
