import { csvCell } from '@inkwell/shared/kernel';
import type { Contacts } from './projection.js';

export type ContactExport = { archived?: boolean; phone?: boolean; email?: boolean; department?: string; departments?: ReadonlySet<string>; selected?: ReadonlySet<string> };

export function directoryRows(directory: Contacts, options: ContactExport) {
  const departments = options.departments ?? (options.department === undefined ? undefined : new Set([options.department]));
  const roles = new Map<string, { jobs: string[]; departments: Set<string> }>();
  function bucket(id: string) {
    let entry = roles.get(id);
    if (!entry) roles.set(id, entry = { jobs: [], departments: new Set() });
    return entry;
  }
  for (const row of directory.crew) {
    if (!row.personId || (departments && (!row.departmentId || !departments.has(row.departmentId)))) continue;
    const entry = bucket(row.personId);
    entry.jobs.push(row.job || 'Crew');
    entry.departments.add(directory.byDepartment.get(row.departmentId ?? '')?.name || 'Missing department');
  }
  if (!departments) for (const row of directory.casting) {
    if (!row.personId) continue;
    const entry = bucket(row.personId);
    entry.jobs.push(directory.characters.get(row.characterId ?? '')?.name ?? 'Missing character');
    entry.departments.add('Cast');
  }
  const columns = ['Name', 'Assignments', 'Departments', ...(options.phone ? ['Work phone'] : []), ...(options.email ? ['Work email'] : [])];
  const rows = directory.people.filter(person => (options.archived || !person.archived) && (!options.selected || options.selected.has(person.id)) &&
    (!departments || roles.has(person.id))).map(person => {
    const assigned = roles.get(person.id);
    return [
      person.displayName, assigned?.jobs.join(', ') ?? '', [...(assigned?.departments ?? [])].join(', '),
      ...(options.phone ? [person.workPhone] : []), ...(options.email ? [person.workEmail] : []),
    ];
  });
  return { columns, rows };
}

export function contactsCsv(directory: Contacts, options: ContactExport = {}) {
  const { columns, rows } = directoryRows(directory, options);
  const cell = (value: string) => csvCell(/^[=+@-]/.test(value.normalize('NFKC').trimStart()) ? "'" + value : value);
  return [columns, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
