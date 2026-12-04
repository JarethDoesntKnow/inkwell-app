import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { canonicalJson, registerHasConflict, type FieldVersion } from '@inkwell/shared/kernel';
import { castKinds, type Contacts } from '@inkwell/shared/modules/contacts';
import { humanFieldLabel } from '../../kernel/ui/ConflictResolution.js';
import { ContactDialog } from './Dialog.js';

const useIsoLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

export const personFields = [
  ['displayName', 'Display name', 120], ['company', 'Company', 120], ['workPhone', 'Work phone', 2000], ['workEmail', 'Work email', 2000],
] as const;

export function PersonForm({ close, save, name = '', blockedReason }: {
  close(): void; save(fields: Record<string, string>): boolean; name?: string; blockedReason?: string;
}) {
  const [error, setError] = useState('');
  return <ContactDialog title="New person" onClose={close}>
    <form onSubmit={event => {
      event.preventDefault();
      if (blockedReason) return;
      const values = Object.fromEntries([...new FormData(event.currentTarget)]
        .filter(([key, value]) => key === 'displayName' || value !== '')) as Record<string, string>;
      values.displayName = values.displayName.trim();
      if (!values.displayName) { setError('Enter a display name.'); return; }
      if (save(values)) close();
    }}>
      {personFields.map(([key, label, limit]) => <label key={key} className="field">{label}
        <input name={key} maxLength={limit} required={key === 'displayName'} defaultValue={key === 'displayName' ? name : ''} />
      </label>)}
      {blockedReason && <p role="alert">{blockedReason}</p>}
      {error && <p role="alert">{error}</p>}
      <button className="btn primary" aria-disabled={blockedReason ? true : undefined}>Create person</button>
    </form>
  </ContactDialog>;
}

export function departmentReviewBasis(directory: Contacts) {
  return canonicalJson(directory.departments.map(row => [row.id, row.name]));
}

export function DepartmentForm({ close, save, stale = false, blockedReason, onReview }: {
  close(): void; save(name: string): boolean; stale?: boolean; blockedReason?: string; onReview?(): void;
}) {
  const [error, setError] = useState('');
  const submitButton = useRef<HTMLButtonElement>(null);
  const submitBlocked = stale || !!blockedReason;
  return <ContactDialog title="New department" onClose={close}>
    <form onSubmit={event => {
      event.preventDefault();
      if (submitBlocked) return;
      const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
      if (!name) { setError('Enter a department name.'); return; }
      if (save(name)) close();
    }}>
      <label className="field">Department name<input required name="name" maxLength={120} onChange={() => { if (error) setError(''); }} /></label>
      {stale && <>
        <p role="alert">Contacts were replaced while this dialog was open. Review before creating a department.</p>
        <button type="button" className="btn" onClick={() => { onReview?.(); submitButton.current?.focus(); }}>Review and continue</button>
      </>}
      {blockedReason && <p role="alert">{blockedReason}</p>}
      {error && <p role="alert">{error}</p>}
      <button ref={submitButton} className="btn primary" aria-disabled={submitBlocked || undefined}>Create department</button>
    </form>
  </ContactDialog>;
}

const fieldOpsVersion = (versions: readonly FieldVersion[] | undefined) =>
  canonicalJson(versions?.map(version => version.operationId) ?? []);

const assignmentLabels = { kind: 'cast role' } as const;

export function assignmentReviewBasis(
  directory: Contacts,
  kind: 'cast' | 'crew',
  existing?: Contacts['crew'][number] | Contacts['casting'][number],
  personId?: string,
  targetId?: string,
) {
  if (existing) {
    const resolvedPerson = existing.storedPersonId
      ? (directory.resolution.get(existing.storedPersonId) ?? existing.storedPersonId)
      : undefined;
    const personRecord = resolvedPerson ? directory.byPerson.get(resolvedPerson) : undefined;
    const keys = ['personId', 'startDate', 'endDate', ...('characterId' in existing ? ['characterId', 'kind'] : ['departmentId', 'job'])];
    return canonicalJson([
      existing.id,
      resolvedPerson ?? null,
      personRecord?.displayName ?? null,
      personRecord?.archived ?? null,
      existing.startDate,
      existing.endDate,
      'characterId' in existing
        ? [existing.characterId ?? null, existing.characterId ? (directory.characters.get(existing.characterId)?.name ?? null) : null, existing.kind]
        : [existing.departmentId ?? null, existing.departmentId ? (directory.byDepartment.get(existing.departmentId)?.name ?? null) : null, existing.job],
      keys.map(key => fieldOpsVersion(existing.fields.get(key))),
    ]);
  }
  const resolvedPerson = personId ? (directory.resolution.get(personId) ?? personId) : undefined;
  return canonicalJson([
    resolvedPerson ?? null,
    resolvedPerson ? (directory.byPerson.get(resolvedPerson)?.displayName ?? null) : null,
    targetId ?? null,
    kind === 'cast'
      ? [...directory.characters].map(([id, record]) => [id, record.name, record.actor ?? null])
      : directory.departments.map(row => [row.id, row.name]),
    directory.people.filter(row => !row.archived).map(row => [row.id, row.displayName]),
  ]);
}

function buildOpenedState(directory: Contacts, existing: Contacts['crew'][number] | Contacts['casting'][number]) {
  const resolvedPerson = existing.storedPersonId
    ? (directory.resolution.get(existing.storedPersonId) ?? existing.storedPersonId)
    : undefined;
  const original: Record<string, string | null | undefined> = {
    personId: resolvedPerson, startDate: existing.startDate, endDate: existing.endDate,
    ...('characterId' in existing ? { characterId: existing.characterId, kind: existing.kind } :
      { departmentId: existing.departmentId, job: existing.job }),
  };
  const seen = new Map(Object.keys(original).map(key => {
    const versions = existing.fields.get(key);
    return [key, { version: fieldOpsVersion(versions), conflicted: registerHasConflict(versions) }] as const;
  }));
  return { id: existing.id, resolvedPerson, original, seen };
}

export function AssignmentForm({ directory, personId, characterId, kind, close, save, existing, docReplaced = false, openedBasis, blockedReason, onReview }: {
  directory: Contacts; personId?: string; characterId?: string; kind: 'cast' | 'crew';
  close(): void; save(fields: Record<string, string | null>, skipped?: string[]): boolean;
  existing?: Contacts['crew'][number] | Contacts['casting'][number];
  docReplaced?: boolean; openedBasis?: string; blockedReason?: string; onReview?(liveExisting?: Contacts['crew'][number] | Contacts['casting'][number]): void;
}) {
  const [opened, setOpened] = useState(() => existing ? buildOpenedState(directory, existing) : null);
  const [formKey, setFormKey] = useState(0);
  const submitButton = useRef<HTMLButtonElement>(null);
  const focusSubmitAfterRemount = useRef(false);
  const liveExisting = opened ? (kind === 'cast' ? directory.casting : directory.crew).find(row => row.id === opened.id) : undefined;
  const activeRecord = liveExisting ?? existing;
  const [search, setSearch] = useState('');
  const [personSearch, setPersonSearch] = useState('');
  const [error, setError] = useState('');
  const [person, setPerson] = useState(opened?.resolvedPerson ?? personId ?? '');
  const [target, setTarget] = useState(existing ?
    ('characterId' in existing ? existing.characterId : existing.departmentId) ?? '' : characterId ?? '');
  const missingRecord = !!opened && !liveExisting;
  const liveBasis = missingRecord ? null : assignmentReviewBasis(directory, kind, liveExisting, person, target);
  const staleAfterReplace = !!docReplaced && !missingRecord && openedBasis !== undefined && liveBasis !== openedBasis;
  const submitBlocked = missingRecord || staleAfterReplace || !!blockedReason;
  const targets = kind === 'cast'
    ? [...directory.characters].map(([id, record]) => ({ id, name: record.name, actor: record.actor }))
    : directory.departments.map(row => ({ ...row, actor: undefined }));
  const targetNames = new Map<string, number>();
  for (const row of targets) targetNames.set(row.name, (targetNames.get(row.name) ?? 0) + 1);
  const matches = targets.filter(row => row.id === target || (row.name + ' ' + (row.actor ?? '')).toLowerCase().includes(search.toLowerCase()));
  const people = directory.people.filter(row => row.id === person || (!row.archived && row.displayName.toLowerCase().includes(personSearch.toLowerCase())));
  const legacy = kind === 'cast' && directory.characters.get(target)?.actor;
  useIsoLayoutEffect(() => {
    if (!focusSubmitAfterRemount.current) return;
    focusSubmitAfterRemount.current = false;
    submitButton.current?.focus();
  }, [formKey]);
  function reviewUpdated() {
    if (liveExisting) {
      const nextOpened = buildOpenedState(directory, liveExisting);
      setOpened(nextOpened);
      setPerson(nextOpened.resolvedPerson ?? '');
      setTarget(('characterId' in liveExisting ? liveExisting.characterId : liveExisting.departmentId) ?? '');
    } else {
      const resolvedPerson = person ? (directory.resolution.get(person) ?? person) : '';
      if (resolvedPerson && !directory.byPerson.has(resolvedPerson)) setPerson('');
      if (target && (kind === 'cast' ? !directory.characters.has(target) : !directory.byDepartment.has(target))) setTarget('');
    }
    setError('');
    focusSubmitAfterRemount.current = true;
    setFormKey(value => value + 1);
    onReview?.(liveExisting);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitBlocked) return;
    const form = new FormData(event.currentTarget);
    const startDate = String(form.get('startDate') ?? '') || null, endDate = String(form.get('endDate') ?? '') || null;
    if (startDate && endDate && startDate > endDate) { setError('End date must be on or after start date.'); return; }
    if (!person || !target) { setError('Choose a person and an assignment.'); return; }
    const resolvedPerson = directory.resolution.get(person) ?? person;
    const fields: Record<string, string | null> = kind === 'cast' ? { characterId: target, kind: String(form.get('kind')) } :
      { departmentId: target, job: String(form.get('job') ?? '').trim() };
    if (kind === 'crew' && !fields.job) { setError('Enter a job title.'); return; }
    const values: Record<string, string | null> = { ...fields, personId: person, startDate, endDate };
    const skipped: string[] = [];
    if (opened) {
      if (!liveExisting) { setError('This assignment is no longer available.'); return; }
      for (const key of Object.keys(values)) {
        if (values[key] !== opened.original[key]) continue;
        const seen = opened.seen.get(key);
        const liveVersions = liveExisting.fields.get(key);
        const liveVersion = fieldOpsVersion(liveVersions);
        if (seen?.conflicted && registerHasConflict(liveVersions) && liveVersion === seen.version) continue;
        delete values[key];
        if (seen?.conflicted && liveVersion !== seen.version) skipped.push(humanFieldLabel(key, assignmentLabels));
      }
    }
    if ('personId' in values && !directory.byPerson.has(resolvedPerson)) {
      setError('The selected person is no longer available.'); return;
    }
    if (kind === 'crew' && 'departmentId' in values && (!values.departmentId || !directory.byDepartment.has(values.departmentId))) {
      setError('The selected department is no longer available.'); return;
    }
    if (kind === 'cast' && 'characterId' in values && (!values.characterId || !directory.characters.has(values.characterId))) {
      setError('The selected character is no longer available.'); return;
    }
    if (save(values, skipped)) close();
  }
  return <ContactDialog title={existing ? 'Edit assignment' : kind === 'cast' ? 'Assign cast' : 'Assign crew'} onClose={close}>
    <form key={formKey} onSubmit={submit}>
      <label className="field">Search people<input value={personSearch} onChange={event => setPersonSearch(event.currentTarget.value)} /></label>
      <label className="field">Person<select required value={person} onChange={event => setPerson(event.currentTarget.value)}>
        <option value="">Choose a person</option>
        {person && !people.some(row => row.id === person) && <option value={person}>Former contact</option>}
        {people.map(row => <option key={row.id} value={row.id}>{row.displayName} · {row.id.slice(0, 8)}</option>)}
      </select></label>
      <label className="field">{kind === 'cast' ? 'Search characters' : 'Search departments'}
        <input value={search} onChange={event => setSearch(event.currentTarget.value)} />
      </label>
      <label className="field">{kind === 'cast' ? 'Character' : 'Department'}
        <select required value={target} onChange={event => setTarget(event.currentTarget.value)}>
          <option value="">Choose {kind === 'cast' ? 'a character' : 'a department'}</option>
          {target && !matches.some(row => row.id === target) && <option value={target}>Unresolved reference</option>}
          {matches.map(row => <option key={row.id} value={row.id}>{row.name}{(targetNames.get(row.name) ?? 0) > 1 && ' · ' + row.id.slice(0, 8)}</option>)}
        </select>
      </label>
      {!matches.length && <p>{kind === 'cast' ? 'No matching character. Add characters in the project database.' : 'No matching department. Add a department in Contacts.'}</p>}
      {legacy && <p>Legacy actor text: {legacy}. Choose the person to link to this character.</p>}
      {kind === 'cast' ? <label className="field">Cast role<select name="kind" defaultValue={activeRecord && 'kind' in activeRecord ? activeRecord.kind : undefined}>
        {castKinds.map(role => <option key={role}>{role}</option>)}
      </select></label> : <label className="field">Job<input name="job" maxLength={120} required defaultValue={activeRecord && 'job' in activeRecord ? activeRecord.job : ''} /></label>}
      <label className="field">Start date<input name="startDate" type="date" defaultValue={activeRecord?.startDate ?? ''} /></label>
      <label className="field">End date<input name="endDate" type="date" defaultValue={activeRecord?.endDate ?? ''} /></label>
      {missingRecord && <p role="alert">This assignment is no longer available.</p>}
      {staleAfterReplace && <>
        <p role="alert">Contacts were replaced while this dialog was open. Review the updated details before saving.</p>
        <button type="button" className="btn" onClick={reviewUpdated}>Review updated assignment</button>
      </>}
      {blockedReason && !missingRecord && <p role="alert">{blockedReason}</p>}
      {error && <p role="alert">{error}</p>}
      <button ref={submitButton} className="btn primary" aria-disabled={submitBlocked || undefined}>{legacy && !existing ? 'Reconcile and assign' : 'Save assignment'}</button>
    </form>
  </ContactDialog>;
}
