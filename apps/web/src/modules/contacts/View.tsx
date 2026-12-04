import { RecoveredProductionText } from '../../kernel/ui/RecoveredProductionText.js';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { canonicalJson, canonicalName, registerHasConflict, tupleKey, plainProductionText, productionLimits, type RegisterWrite } from '@inkwell/shared/kernel';
import {
  addContactRecord, contactText, departmentOrder, editContacts, internalContactFields, mergeContacts, moveDepartment, previewContactMerge, refreshDepartmentPositions, updateContactAssignment, type Contacts,
} from '@inkwell/shared/modules/contacts';
import { updateViewPayload } from '../../core/modules/navigation.js';
import type { ViewContext } from '../../core/modules/api.js';
import { CollaborativeTextInput } from '../../kernel/editor/CollaborativeTextInput.js';
import { capitalizeLabel, FieldConflicts, formatConflictValue, formatConflictWarning, formatOrdinalPosition, humanFieldLabel } from '../../kernel/ui/ConflictResolution.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { ContactDialog } from './Dialog.js';
import { useStore } from '../../lib/store.js';
import { usePaneLabel } from '../../lib/pane.js';
import { ContactBacklinks } from './Backlinks.js';
import Archive from './Archive.js';
import Permission from './Permission.js';
import type { Doc } from 'yjs';
import { AssignmentForm, assignmentReviewBasis, DepartmentForm, departmentReviewBasis, PersonForm, personFields } from './Forms.js';
import { contactGesture, history, stepContactField } from './history.js';
import { sourceReady, type DocConnection } from '../../kernel/sync/index.js';
import { contactReceipt, contactReplica, mayEditContacts, useContacts } from './model.js';
import type { ContactsPayload } from './navigation.js';
import './contacts.css';

type Person = Contacts['people'][number];
type PermissionField = 'allowPublicPhone' | 'allowPublicEmail';
const permissionValueField = (field: PermissionField) => field === 'allowPublicPhone' ? 'workPhone' : 'workEmail';
const permissionApprovedField = (field: PermissionField) => field === 'allowPublicPhone' ? 'publicPhoneApproved' : 'publicEmailApproved';
export function permissionVersion(person: Person, field: PermissionField) {
  const valueField = permissionValueField(field);
  const approvedField = permissionApprovedField(field);
  return canonicalJson([
    person.id, person.aliases, person[field], person[valueField],
    person.fields.get(field)?.map(version => version.operationId),
    person.fields.get(valueField)?.map(version => version.operationId),
    person.fields.get(approvedField)?.map(version => version.operationId),
  ]);
}
export function isPermissionDialogStale(
  opened: { personId: string; field: PermissionField; version: string; seenValue: string },
  person: Person | undefined,
): boolean {
  if (!person || opened.personId !== person.id) return true;
  return opened.version !== permissionVersion(person, opened.field)
    || opened.seenValue !== person[permissionValueField(opened.field)];
}
type Assignment = Contacts['crew'][number] | Contacts['casting'][number];

const contactFieldLabels = { kind: 'cast role' } as const;
const contactRecordKind = {
  ctPeople: 'Person',
  ctDepartments: 'Department',
  ctCrew: 'Crew assignment',
  ctCasting: 'Cast assignment',
} as const;

const mergeFieldMeta: readonly [string, string, (value: unknown) => string][] = [
  ['displayName', 'Display name', v => String(v || 'Blank')],
  ['company', 'Company', v => String(v || 'Blank')],
  ['workPhone', 'Work phone', v => String(v || 'Blank')],
  ['workEmail', 'Work email', v => String(v || 'Blank')],
  ['archived', 'Archived status', v => v === true ? 'Archived' : 'Active'],
  ['allowPublicPhone', 'Public phone permission', v => v === true ? 'Allowed' : 'Off'],
  ['allowPublicEmail', 'Public email permission', v => v === true ? 'Allowed' : 'Off'],
];

function Field({ label, value, max, save, undo, conflicted = false, fieldVersion, onSkipped }: {
  label: string; value: string; max: number; save?: (value: string) => void; undo?: (redo: boolean) => void; conflicted?: boolean;
  fieldVersion?: string; onSkipped?: () => void;
}) {
  const [draft, setDraft] = useState<string>();
  const baseline = useRef(value);
  const seenVersion = useRef(fieldVersion);
  const seenConflicted = useRef(conflicted);
  const cancelled = useRef(false);
  const confirmed = useRef(false);
  return <label className="field">{label}<input readOnly={!save} maxLength={max} value={draft ?? value}
    onFocus={() => {
      baseline.current = value;
      seenVersion.current = fieldVersion;
      seenConflicted.current = conflicted;
      cancelled.current = false;
      confirmed.current = false;
    }}
    onChange={event => {
      if (draft === undefined) {
        baseline.current = value;
        seenVersion.current = fieldVersion;
        seenConflicted.current = conflicted;
      }
      setDraft(event.currentTarget.value);
    }}
    onKeyDown={event => {
      const key = event.key.toLowerCase();
      if (draft === undefined && undo && (event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
        event.preventDefault();
        event.stopPropagation();
        undo(key === 'y' || event.shiftKey);
      }
      if (event.key === 'Escape') { cancelled.current = true; event.currentTarget.blur(); }
      if (event.key === 'Enter') {
        if (conflicted) confirmed.current = true;
        event.currentTarget.blur();
      }
    }}
    onBlur={() => {
      if (!cancelled.current) {
        const sameOps = fieldVersion === undefined || fieldVersion === seenVersion.current;
        if (draft !== undefined) {
          if (draft !== baseline.current) save?.(draft);
          else if (seenConflicted.current && conflicted && sameOps) save?.(draft);
          else if (seenConflicted.current && !sameOps) onSkipped?.();
        } else if (confirmed.current) {
          if (seenConflicted.current && conflicted && sameOps) save?.(value);
          else if (seenConflicted.current && !sameOps) onSkipped?.();
        }
      }
      confirmed.current = false;
      setDraft(undefined);
    }} /></label>;
}

function duplicate(a: Person, b: Person) {
  return a.id !== b.id && !b.archived && (
    (!!a.displayName && canonicalName(a.displayName) === canonicalName(b.displayName)) ||
    (!!a.workEmail && a.workEmail.trim().toLowerCase() === b.workEmail.trim().toLowerCase()) ||
    (!!a.workPhone && a.workPhone.trim() === b.workPhone.trim()));
}

export function contactsEditBlockReason(canEdit: boolean, conn: DocConnection | null, doc: Doc | undefined): string | undefined {
  const state = useStore.getState();
  const role = state.projects.find(project => project.id === state.projectId)?.role;
  if (!canEdit || (role !== 'owner' && role !== 'editor') || conn?.readOnly || conn?.state === 'readonly' || conn?.state === 'denied') {
    return 'Editing requires project editor access.';
  }
  if (conn?.state === 'error') {
    return 'Contacts could not connect. Wait for the connection to recover before editing.';
  }
  if (conn && !conn.replacedBy && conn.state === 'offline' && !conn.hasSynced && !conn.cachedSync) {
    return 'Contacts are unavailable offline until synced.';
  }
  if (!conn || !doc || doc !== conn.ydoc || conn.replacedBy || !sourceReady(conn, true)) {
    return 'Contacts are still syncing. Wait for sync to finish before editing.';
  }
  if (!mayEditContacts(conn)) {
    return 'Contacts are still syncing. Wait for sync to finish before editing.';
  }
  return undefined;
}

export default function View({ payload, projectId, canEdit, activeTab }: ViewContext<ContactsPayload>) {
  const { conn, doc, directory } = useContacts(projectId);
  const label = usePaneLabel();
  const owner = useStore(state => state.projects.find(project => project.id === projectId)?.role === 'owner');
  const scope = payload.historyDocId ?? 'directory';
  const [selection, setSelection] = useState(payload.ref);
  const selectionRef = useRef(payload.ref);
  function select(ref: string | undefined) {
    selectionRef.current = ref;
    setSelection(ref);
    if (activeTab?.kind === 'contacts.directory' || activeTab?.kind === 'contacts.person') {
      updateViewPayload(activeTab.id, { kind: activeTab.kind, payload: { ref, historyDocId: payload.historyDocId } });
    }
  }
  const [dialog, show] = useState<'newPerson' | 'assignCast' | 'assignCrew' | 'department' | 'merge' | 'export' | 'permission' | 'archive' | 'positions' | undefined>(payload.action);
  const [assignment, editAssignment] = useState<Assignment>();
  const [dialogDoc, setDialogDoc] = useState<Doc>();
  const [dialogBasis, setDialogBasis] = useState<string>();
  const [permission, setPermission] = useState<{ personId: string; field: PermissionField; version: string; allow: boolean; seenValue: string; notice?: string }>();
  const [mergeWith, setMergeWith] = useState('');
  const [mergeBasis, setMergeBasis] = useState<{ target: string; version: string }>();
  const [menu, setMenu] = useState<{ id: string; opener: HTMLButtonElement; x: number; y: number }>();
  const menuFocus = useMenuFocus(menu?.opener ?? null, () => setMenu(undefined), menu);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [rankBasis, setRankBasis] = useState('');
  const [department, setDepartment] = useState('');
  const [archived, setArchived] = useState(false);
  const [limit, setLimit] = useState(50);
  const [bulk, setBulk] = useState(false);
  const [selectedPeople, setSelectedPeople] = useState<ReadonlySet<string>>(() => new Set());
  const [message, notify] = useState('');
  const [error, setError] = useState('');
  const opener = useRef<HTMLButtonElement>(null), back = useRef<HTMLButtonElement>(null), searchInput = useRef<HTMLInputElement>(null), mergeButton = useRef<HTMLButtonElement>(null);
  const focus = useRef<'back' | 'list' | undefined>(undefined);
  const dragging = useRef<string | undefined>(undefined);
  const edit = canEdit && mayEditContacts(conn);
  const crewSelection = activeTab?.kind === 'contacts.crew' ? directory?.crew.find(row => row.id === selection) : undefined;
  const selected = crewSelection?.personId ?? selection;
  const person = selected === undefined ? undefined : directory?.byPerson.get(directory.resolution.get(selected) ?? selected);
  useLayoutEffect(() => {
    if (focus.current === 'back' && person) back.current?.focus();
    if (focus.current === 'list') restoreFocus(opener.current?.isConnected ? opener.current : searchInput.current);
    if (focus.current !== 'back' || person) focus.current = undefined;
  }, [person?.id, selection]);

  const endpoint = '/api/projects/' + encodeURIComponent(projectId ?? '') + '/contacts/';
  const close = () => {
    show(undefined);
    editAssignment(undefined);
    setDialogDoc(undefined);
    setDialogBasis(undefined);
    if (payload.action && activeTab?.kind === 'contacts.directory') {
      updateViewPayload(activeTab.id, { kind: activeTab.kind, payload: { ref: selectionRef.current, historyDocId: payload.historyDocId } });
    }
  };
  const archiveDialog = dialog === 'archive' && projectId
    ? <Archive key={projectId} projectId={projectId} endpoint={endpoint} owner={owner} close={close} />
    : null;
  if (!doc || !directory) return <>
    <div className="view-body" tabIndex={0}>
      <h1>Contacts</h1><p>All project members can read contact details and production notes.</p>
      <p role="status">{conn?.state === 'denied' ? 'Access to Contacts was denied.' :
        conn?.state === 'error' ? 'Contacts could not connect.' : conn?.state === 'offline' ? 'Contacts are unavailable offline.' : 'Loading Contacts…'}</p>
    </div>
    {archiveDialog}
  </>;
  const run = (change: (origin: symbol) => void, result = 'Contacts updated', field?: string) => {
    const blockedReason = contactsEditBlockReason(canEdit, conn, doc);
    if (blockedReason || !doc) { setError(blockedReason ?? 'Contacts are still syncing. Wait for sync to finish before editing.'); return false; }
    try {
      contactGesture(doc, scope, change, field);
      setError('');
      notify(prev => prev === result ? result + "\u00A0" : result);
      return true;
    } catch (error) { setError((error as Error).message); return false; }
  };
  const write = (writes: RegisterWrite[], result = 'Contacts updated') => run(origin => editContacts(doc, contactReplica(), writes, origin),
    result, writes.length === 1 ? tupleKey(writes[0].slice(0, 3) as string[]) : undefined);
  const fieldOpsVersion = (versions: readonly { operationId: string }[] | undefined) =>
    canonicalJson(versions?.map(version => version.operationId) ?? []);
  const resolveConflict = (map: 'ctPeople' | 'ctDepartments' | 'ctCrew' | 'ctCasting', id: string, field: string, value: unknown, hidden = false): boolean => {
    if (field === 'placement') return false;
    const resolvedNotice = `Resolved ${humanFieldLabel(field, contactFieldLabels)} conflict.`;
    if (map === 'ctPeople' && (field === 'allowPublicPhone' || field === 'allowPublicEmail')) {
      if (value === true) {
        if (hidden || !person || person.id !== id) return false;
        setPermission({ personId: person.id, field, version: permissionVersion(person, field), allow: true, seenValue: person[permissionValueField(field)], notice: resolvedNotice });
        show('permission');
        return false;
      }
      return write([['ctPeople', id, field, value]], resolvedNotice);
    }
    if (map === 'ctDepartments' && field === 'name') {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) { setError('Enter a department name.'); return false; }
      return write([['ctDepartments', id, 'name', trimmed]], resolvedNotice);
    }
    if (map === 'ctPeople' && field === 'displayName') {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) { setError('Enter a display name.'); return false; }
      return write([['ctPeople', id, 'displayName', trimmed]], resolvedNotice);
    }
    if ((map === 'ctCrew' || map === 'ctCasting') && field !== 'exists') {
      return run(origin => updateContactAssignment(doc, contactReplica(), map, id, { [field]: value as string | null }, origin), resolvedNotice);
    }
    return write([[map, id, field, value]], resolvedNotice);
  };
  const manager = edit && doc && conn && doc === conn.ydoc && !directory.blocked ? history(doc, scope) : null;
  const castPeople = new Set(directory.casting.map(row => row.personId));
  const crewPeople = new Set(directory.crew.filter(row => !department || row.departmentId === department).map(row => row.personId));
  const shown = directory.people.filter(row => (archived || !row.archived) &&
    (filter !== 'cast' || castPeople.has(row.id)) && ((filter !== 'crew' && !department) || crewPeople.has(row.id)) &&
    (row.displayName + ' ' + row.company).toLowerCase().includes(search.trim().toLowerCase()));
  const assignments = person ? [...directory.casting, ...directory.crew].filter(row => row.personId === person.id) :
    [...directory.casting, ...directory.crew].filter(row => !row.personId);
  const startAssignment = (kind: 'assignCast' | 'assignCrew', existing?: Assignment) => {
    const liveExisting = existing?.id ? existing : undefined;
    const charId = existing && 'characterId' in existing ? existing.characterId : payload.characterId;
    editAssignment(existing);
    setDialogDoc(doc);
    setDialogBasis(assignmentReviewBasis(directory, kind === 'assignCast' ? 'cast' : 'crew', liveExisting, person?.id, liveExisting ? undefined : charId));
    show(kind);
  };
  const move = (id: string, before?: string) => run(origin => moveDepartment(doc, contactReplica(), id, before, origin), 'Department moved');
  const choices = person && directory.people.filter(row => row.id !== person.id && !row.archived);
  const resolvedMergeTarget = person && mergeWith ? directory.byPerson.get(directory.resolution.get(mergeWith) ?? mergeWith) : undefined;
  const other = resolvedMergeTarget && resolvedMergeTarget.id !== person?.id && !resolvedMergeTarget.archived ? resolvedMergeTarget : undefined;
  const merge = person && other && dialog === 'merge' ? previewContactMerge(directory, person.id, other.id) : null;
  const mergeUnavailable = !mergeWith ? undefined : !resolvedMergeTarget
    ? 'The selected contact is no longer available.'
    : resolvedMergeTarget.id === person?.id
      ? 'These contacts were already merged.'
      : resolvedMergeTarget.archived
        ? 'The selected contact was archived while you reviewed this merge.'
        : undefined;
  const mergeStale = !!merge && (mergeBasis?.target !== other?.id || mergeBasis?.version !== merge.version);
  const writable = edit && !directory.blocked;
  const editBlockReason = !writable ? (directory.blocked ? 'Contacts storage needs repair.' : contactsEditBlockReason(canEdit, conn, doc)) : undefined;
  const mergeBlocked = !writable || !merge || !other || !!mergeUnavailable || mergeStale;
  const selectMergeTarget = (nextId: string) => {
    setMergeWith(nextId);
    const nextPreview = person && nextId ? previewContactMerge(directory, person.id, nextId) : null;
    setMergeBasis(nextPreview ? { target: nextId, version: nextPreview.version } : undefined);
  };
  const undoField = (map: string, id: string, field: string) => manager ? (redo: boolean) => {
    if (mayEditContacts(conn)) stepContactField(manager, tupleKey([map, id, field]), redo);
  } : undefined;
  const seenAt = (operationId: string) => {
    const ts = contactReceipt(doc, operationId);
    return ts !== undefined ? new Date(ts).toLocaleString() : undefined;
  };
  const formatContactValue = (field: string, value: unknown): string => {
    if (field === 'exists') return value === true ? 'Active' : 'Removed';
    if (field === 'archived') return value === true ? 'Archived' : 'Active';
    if (field === 'allowPublicPhone' || field === 'allowPublicEmail') return value === true ? 'Allowed' : 'Off';
    if (field === 'personId' && typeof value === 'string') {
      const target = directory.byPerson.get(directory.resolution.get(value) ?? value);
      return target?.displayName || 'Unavailable person';
    }
    if (field === 'departmentId' && typeof value === 'string') {
      return directory.byDepartment.get(value)?.name || 'Unavailable department';
    }
    if (field === 'characterId' && typeof value === 'string') {
      return directory.characters.get(value)?.name || 'Unavailable character';
    }
    return formatConflictValue(value);
  };
  const notes = person && doc && conn && doc === conn.ydoc && sourceReady(conn, Boolean(conn.cachedSync)) ? (plainProductionText(doc, contactText(person.id)) ??
    (writable && !doc.share.has(contactText(person.id)) ? doc.getText(contactText(person.id)) : null)) : null;

  const positionsUnsynced = conn?.state !== 'synced' || conn.provider.hasUnsyncedChanges;
  const positionsBlocked = !writable || positionsUnsynced || rankBasis !== departmentOrder(doc).basis;
  return <><section className="contacts-shell" tabIndex={0} aria-label={label('Contacts workspace')}>
    <header>
      <h1>Contacts</h1>
      <p>All project members can read contact details and production notes.</p>
      {directory.hiddenConflicts.length > 0 && <details>
        <summary>Conflicting fields on unavailable records</summary>
        <ul>{directory.hiddenConflicts.map(({ map, id, label: recordLabel, warnings, fields }) =>
          <li key={tupleKey([map, id])}>
            <strong>{contactRecordKind[map]} · {recordLabel || 'Unnamed record'}</strong>
            {' · '}
            {warnings.map(warning => formatConflictWarning(warning, contactFieldLabels)).join(' · ')}
            <FieldConflicts
              fields={fields}
              labels={contactFieldLabels}
              exclude={internalContactFields}
              formatValue={formatContactValue}
              receipt={seenAt}
              canResolve={field => field !== 'placement' && !(map === 'ctPeople' && (field === 'allowPublicPhone' || field === 'allowPublicEmail'))}
              resolve={writable ? (field, value) => resolveConflict(map, id, field, value, true) : undefined}
            />
          </li>)}</ul>
      </details>}
      {conn?.state === 'offline' && <p role="status">Offline. Changes will sync when you reconnect.</p>}
      <div className="row wrap contacts-actions">
        {writable && <>
          <button className="btn primary" onClick={() => show('newPerson')}>New person</button>
          <button className="btn" onClick={() => startAssignment('assignCast')}>Assign cast</button>
          <button className="btn" onClick={() => startAssignment('assignCrew')}>Assign crew</button>
          <button className="btn" aria-disabled={!manager?.canUndo()} onClick={() => {
            if (mayEditContacts(conn) && manager?.canUndo()) { manager.undo(); notify('Contacts change undone'); }
          }}>Undo</button>
        </>}
        <button className="btn" onClick={() => show('export')}>Export directory</button>
        <button className="btn" onClick={() => show('archive')}>Private archive</button>
      </div>
      <p role="status">{message}</p>
    <RecoveredProductionText entries={directory.recoveryText} />
      {(error || directory.invalid > 0 || directory.blocked) && <p role="alert">{error ||
        (directory.blocked ? 'Contacts storage needs repair.' : 'Some invalid contact data was skipped.')}</p>}
    </header>
    <div className="contacts-layout" data-detail={!!person}>
      <section className="contacts-directory" aria-label={label('Directory')}>
        <h2>Directory</h2>
        <label className="field">{label('Search people')}<input type="search" ref={searchInput} value={search} onChange={event => {
          setSearch(event.currentTarget.value); setLimit(50);
        }} /></label>
        <div className="contacts-filters">
          <label className="field">Roles<select value={filter} onChange={event => setFilter(event.currentTarget.value)}>
            <option value="all">All roles</option><option value="cast">Cast</option><option value="crew">Crew</option>
          </select></label>
          <label className="field">Department<select value={department} onChange={event => setDepartment(event.currentTarget.value)}>
            <option value="">All departments</option>
            {directory.departments.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
        </div>
        <label className="contacts-flag"><input type="checkbox" checked={archived} onChange={event => setArchived(event.currentTarget.checked)} /> Show archived</label>
        <button className="btn" aria-pressed={bulk} onClick={() => {
          setBulk(!bulk);
          if (bulk) setSelectedPeople(new Set());
        }}>{bulk ? 'Clear selection' : 'Select people for export'}</button>
        {bulk && <p role="status">{selectedPeople.size} selected</p>}
        <p>{shown.length} {shown.length === 1 ? 'person' : 'people'}</p>
        {!shown.length && <p>{directory.people.length ? 'No people match these filters.' : 'No contacts yet.'}</p>}
        <ul className="contacts-list">{shown.slice(0, limit).map(row => {
          const open = (button: HTMLButtonElement) => {
            opener.current = button;
            if (row.id === selection) back.current?.focus();
            else { focus.current = 'back'; select(row.id); }
          };
          const openMenu = (button: HTMLButtonElement, x: number, y: number) => setMenu({
            id: row.id, opener: button, x, y,
          });
          const key = (event: KeyboardEvent<HTMLButtonElement>) => {
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            openMenu(event.currentTarget, box.left, box.bottom);
          };
          return <li key={row.id}>
            {bulk && <label className="contacts-flag"><input type="checkbox" checked={selectedPeople.has(row.id)}
              onChange={event => {
                const next = new Set(selectedPeople);
                if (event.currentTarget.checked) {
                  if (next.size >= 100) { notify('Select up to 100 people per export.'); return; }
                  next.add(row.id);
                } else next.delete(row.id);
                setSelectedPeople(next);
              }} /> Select {row.displayName || 'unnamed person'}</label>}
            <button className="btn" aria-current={row.id === person?.id ? 'true' : undefined} onClick={event => open(event.currentTarget)}
              aria-haspopup="menu" onKeyDown={key} onContextMenu={event => {
                event.preventDefault();
                openMenu(event.currentTarget, event.clientX, event.clientY);
              }}>
              {row.displayName || 'Unnamed person'}{row.archived && ' · Archived'}
            </button>
          </li>;
        })}</ul>
        {shown.length > limit && <button className="btn" onClick={() => setLimit(limit + 50)}>Show more people</button>}
        {directory.tombstones.length > 0 && <details>
          <summary>Removed people ({directory.tombstones.length})</summary>
          <ul className="contacts-list">{directory.tombstones.slice(0, limit).map(row => <li key={row.id}>
            {row.displayName || 'Unnamed contact'} · Removed
            {writable && <button className="btn" onClick={() => {
              if (write([['ctPeople', row.id, 'exists', true]])) { focus.current = 'back'; select(row.id); }
            }}>Restore {row.displayName || 'contact'}</button>}
          </li>)}</ul>
          {directory.tombstones.length > limit && <button className="btn" onClick={() => setLimit(limit + 50)}>Show more removed people</button>}
        </details>}
        <details className="contacts-departments">
          <summary>Departments</summary>
          {writable && <button className="btn" onClick={() => { setDialogDoc(doc); setDialogBasis(departmentReviewBasis(directory)); show('department'); }}>New department</button>}
          {!directory.departments.length && <p>No departments yet.</p>}
          {error.includes('There is no room') && writable && <button className="btn" onClick={() => {
            setRankBasis(departmentOrder(doc).basis); show('positions');
          }}>Review department positions</button>}
          <ul className="contacts-list">{directory.departments.map((row, index, rows) => <li key={row.id} draggable={writable}
            onDragStart={event => { dragging.current = row.id; event.dataTransfer.setData('text/plain', 'Department'); }}
            onDragEnd={() => { dragging.current = undefined; }}
            onDragOver={event => { if (dragging.current) event.preventDefault(); }}
            onDrop={event => { event.preventDefault(); if (dragging.current) move(dragging.current, row.id); dragging.current = undefined; }}>
            <Field label={label('Department name ' + (index + 1))} value={row.name} max={120}
              conflicted={registerHasConflict(row.fields.get('name'))}
              fieldVersion={fieldOpsVersion(row.fields.get('name'))}
              onSkipped={() => notify('Department name changed elsewhere and was kept as updated.')}
              undo={undoField('ctDepartments', row.id, 'name')} save={writable ? name => {
                const trimmed = name.trim();
                if (!trimmed) { setError('Enter a department name.'); return; }
                write([['ctDepartments', row.id, 'name', trimmed]]);
              } : undefined} />
            {row.warnings.length > 0 && <p>{row.warnings.map(warning => formatConflictWarning(warning, contactFieldLabels)).join(' · ')}</p>}
            <FieldConflicts
              fields={row.fields}
              labels={contactFieldLabels}
              formatValue={formatContactValue}
              orderSummary={formatOrdinalPosition(index, rows.length)}
              receipt={seenAt}
              canResolve={field => field !== 'placement'}
              resolve={writable ? (field, value) => resolveConflict('ctDepartments', row.id, field, value) : undefined}
            />
            {writable && <div className="row wrap contacts-actions">
              <button className="btn" aria-label={'Move earlier: ' + row.name} aria-disabled={index === 0}
                onClick={() => { if (index) move(row.id, rows[index - 1].id); }}>Move earlier</button>
              <button className="btn" aria-label={'Move later: ' + row.name} aria-disabled={index === rows.length - 1}
                onClick={() => { if (index < rows.length - 1) move(row.id, rows[index + 2]?.id); }}>Move later</button>
            </div>}
          </li>)}</ul>
        </details>
        {!person && directory.characters.size > 0 && <details>
          <summary>Characters and legacy actor text</summary>
          <ul className="contacts-list">{[...directory.characters].filter(([, row]) => row.actor).slice(0, 50).map(([id, row]) => <li key={id}>
            <span>{row.name} · Legacy actor: {row.actor}</span>
            {writable && <button className="btn" onClick={() => startAssignment('assignCast', {
              id: '', characterId: id, kind: 'principal', startDate: null, endDate: null, warnings: [], personId: undefined, storedPersonId: undefined, fields: new Map(),
            })}>Reconcile {row.name}</button>}
          </li>)}</ul>
        </details>}
      </section>
      <section className="contacts-detail" aria-label={label('Contact details')}>
        {person ? <>
          <button className="btn" ref={back} onClick={() => { focus.current = 'list'; select(undefined); }}>Back to directory</button>
          <div key={person.id}>
            <h2>{person.displayName || 'Unnamed person'}</h2>
            {person.archived && <p role="status">Contact archived</p>}
            {person.warnings.length > 0 && <ul>{person.warnings.map(warning => <li key={warning}>{formatConflictWarning(warning, contactFieldLabels)}</li>)}</ul>}
            <FieldConflicts
              fields={person.fields}
              labels={contactFieldLabels}
              exclude={internalContactFields}
              formatValue={formatContactValue}
              receipt={seenAt}
              resolve={writable ? (field, value) => resolveConflict('ctPeople', person.id, field, value) : undefined}
            />
            {personFields.map(([field, name, max]) => <Field key={field} label={label(name)} value={person[field]} max={max}
              conflicted={registerHasConflict(person.fields.get(field))}
              fieldVersion={fieldOpsVersion(person.fields.get(field))}
              onSkipped={() => notify(name + ' changed elsewhere and was kept as updated.')}
              undo={undoField('ctPeople', person.id, field)} save={writable ? value => {
                if (field === 'displayName') {
                  const trimmed = value.trim();
                  if (!trimmed) { setError('Enter a display name.'); return; }
                  write([['ctPeople', person.id, field, trimmed]]);
                  return;
                }
                write([['ctPeople', person.id, field, value]]);
              } : undefined} />)}
            {notes && <label className="field">Production notes<CollaborativeTextInput text={notes}
              label={label('Production notes')} history={manager ?? undefined} max={productionLimits.localNote} editable={() => canEdit && mayEditContacts(conn)} readOnly={!writable} /></label>}
            {person.notes.filter(note => note.id !== person.id && note.text).map(note =>
              <details key={note.id}><summary>Notes from merged contact {note.id}</summary><p className="contacts-notes">{note.text}</p></details>)}
            {(['allowPublicPhone', 'allowPublicEmail'] as const).map(field => <label key={field} className="contacts-flag">
              <input type="checkbox" checked={person[field]} aria-disabled={!writable}
                onClick={event => { if (!writable) event.preventDefault(); }}
                onKeyDown={event => { if (!writable && (event.key === ' ' || event.key === 'Enter')) event.preventDefault(); }}
                onChange={() => { if (!writable) return; setPermission({ personId: person.id, field, version: permissionVersion(person, field), allow: !person[field], seenValue: person[permissionValueField(field)] }); show('permission'); }} />
              {field === 'allowPublicPhone' ? 'Allow phone on approved public contact cards' : 'Allow email on approved public contact cards'}
            </label>)}
            <details>
              <summary>Field history and aliases</summary>
              <ul>{person.aliases.map(id => <li key={id}>{id}</li>)}</ul>
              {[...person.fields].filter(([field, versions]) => field !== 'exists' && !internalContactFields.has(field) && versions.length > 1).map(([field, versions]) =>
                <details key={field}><summary>{capitalizeLabel(humanFieldLabel(field, contactFieldLabels))}</summary><ol>{versions.map(({ operationId, v, writer, t }) =>
                  <li key={operationId}>{formatContactValue(field, v)} · Writer {writer} · Logical time {t}
                    {seenAt(operationId) !== undefined && <> · First seen on this device {seenAt(operationId)}</>}
                  </li>)}</ol></details>)}
            </details>
            {writable && <div className="row wrap contacts-actions">
              <button className="btn" onClick={() => write([['ctPeople', person.id, 'archived', !person.archived]])}>
                {person.archived ? 'Restore person' : 'Archive person'}
              </button>
              <button className="btn" onClick={() => {
                selectMergeTarget(choices?.find(row => duplicate(person, row))?.id ?? '');
                show('merge');
              }}>Merge duplicate</button>
            </div>}
            {choices?.some(row => duplicate(person, row)) && <p>Possible duplicates: {choices.filter(row => duplicate(person, row)).map(row => row.displayName).join(', ')}</p>}
          </div>
        </> : <p>{selection ? 'This contact or assignment is unavailable.' : 'Select a person to see their work details and assignments.'}</p>}
        {person && <ContactBacklinks doc={doc} directory={directory} id={person.id} />}
        {(person || assignments.length > 0) && <>
          <h3>{person ? 'Assignments' : 'Unresolved assignments'}</h3>
          {!assignments.length && <p>No assignments yet.</p>}
          <ul className="contacts-list">{assignments.slice(0, limit).map(row => {
            const cast = 'kind' in row;
            const name = cast ? (directory.characters.get(row.characterId ?? '')?.name ?? 'Missing character') :
              [row.job, directory.byDepartment.get(row.departmentId ?? '')?.name || 'Missing department'].filter(Boolean).join(' · ');
            const deptCrew = !cast ? directory.crew.filter(entry => entry.departmentId === row.departmentId) : [];
            const crewOrder = !cast ? formatOrdinalPosition(
              deptCrew.findIndex(entry => entry.id === row.id),
              deptCrew.length,
              directory.byDepartment.get(row.departmentId ?? '')?.name,
            ) : undefined;
            return <li key={row.id} data-contact-assignment>
              <strong>{name}</strong>{cast && row.kind && <span> · {row.kind}</span>}
              {(row.startDate || row.endDate) && <p>{row.startDate ?? 'Open start'} to {row.endDate ?? 'Open end'}</p>}
              {row.warnings.length > 0 && <p>{row.warnings.map(warning => formatConflictWarning(warning, contactFieldLabels)).join(' · ')}</p>}
              <FieldConflicts
                fields={row.fields}
                labels={contactFieldLabels}
                formatValue={formatContactValue}
                orderSummary={crewOrder}
                receipt={seenAt}
                canResolve={field => field !== 'placement'}
                resolve={writable ? (field, value) => resolveConflict(cast ? 'ctCasting' : 'ctCrew', row.id, field, value) : undefined}
              />
              {writable && <div className="row wrap contacts-actions">
                <button className="btn" onClick={() => startAssignment(cast ? 'assignCast' : 'assignCrew', row)}>Edit {name}</button>
                <button className="btn" data-archive-assignment onClick={event => {
                  if (write([[cast ? 'ctCasting' : 'ctCrew', row.id, 'exists', false]])) {
                    focusAfterRowRemoval(event.currentTarget, '[data-contact-assignment]', '[data-archive-assignment]', back.current ?? searchInput.current);
                  }
                }}>Archive {name}</button>
              </div>}
            </li>;
          })}</ul>
          {assignments.length > limit && <button className="btn" onClick={() => setLimit(limit + 50)}>Show more assignments</button>}
        </>}
      </section>
    </div>
    {menu && createPortal(<div className="context-menu contacts-menu" role="menu" aria-label="Contact actions" ref={menuFocus.ref}
      onKeyDown={menuFocus.onKeyDown}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined); }}>
      <button className="menu-item" role="menuitem" onClick={() => {
        opener.current = menu.opener;
        setMenu(undefined);
        if (selection === menu.id) back.current?.focus();
        else { focus.current = 'back'; select(menu.id); }
      }}>Open contact</button>
    </div>, document.body)}
    {canEdit && dialog === 'newPerson' && <PersonForm blockedReason={editBlockReason} close={close} save={fields => run(origin => {
      const id = addContactRecord(doc, contactReplica(), 'ctPeople', fields, origin);
      focus.current = 'back'; select(id);
    }, 'Person created')} />}
    {canEdit && (dialog === 'assignCast' || dialog === 'assignCrew') && <AssignmentForm directory={directory}
      kind={dialog === 'assignCast' ? 'cast' : 'crew'} personId={person?.id}
      characterId={assignment && 'characterId' in assignment ? assignment.characterId : payload.characterId}
      existing={assignment?.id ? assignment : undefined}
      docReplaced={dialogDoc !== undefined && dialogDoc !== doc}
      openedBasis={dialogBasis}
      blockedReason={editBlockReason}
      onReview={live => {
        setDialogDoc(doc);
        if (live) editAssignment(live);
        setDialogBasis(assignmentReviewBasis(directory, dialog === 'assignCast' ? 'cast' : 'crew', live, person?.id,
          live ? undefined : (assignment && 'characterId' in assignment ? assignment.characterId : payload.characterId)));
      }}
      close={close} save={(fields, skipped = []) => {
        const note = skipped.length ? ' Changed elsewhere and kept as updated: ' + skipped.join(', ') + '.' : '';
        if (assignment?.id && !Object.keys(fields).length) {
          if (note) notify('No changes written.' + note);
          return true;
        }
        return run(origin => {
          const map = dialog === 'assignCast' ? 'ctCasting' : 'ctCrew';
          if (assignment?.id) updateContactAssignment(doc, contactReplica(), map, assignment.id, fields, origin);
          else addContactRecord(doc, contactReplica(), map, fields, origin);
        }, 'Assignment saved.' + note);
      }} />}
    {canEdit && dialog === 'department' && <DepartmentForm
      stale={dialogDoc !== undefined && dialogDoc !== doc && dialogBasis !== undefined && dialogBasis !== departmentReviewBasis(directory)}
      blockedReason={editBlockReason}
      onReview={() => { setDialogDoc(doc); setDialogBasis(departmentReviewBasis(directory)); }}
      close={close}
      save={name => run(origin => addContactRecord(doc, contactReplica(), 'ctDepartments', { name }, origin), 'Department created')} />}
    {canEdit && dialog === 'merge' && person && <ContactDialog title="Merge duplicate contacts" onClose={close}>
      <label className="field">Duplicate person<select value={other ? other.id : ''} onChange={event => selectMergeTarget(event.currentTarget.value)}>
        <option value="">Choose a person</option>
        {choices?.map(row => <option key={row.id} value={row.id}>{row.displayName} · {row.id}</option>)}
      </select></label>
      {mergeUnavailable && <p role="alert">{mergeUnavailable}</p>}
      {mergeStale && other && merge && <>
        <p role="alert">One of these contacts changed while you reviewed this merge. Review the updated preview before merging.</p>
        <button className="btn" onClick={() => { setMergeBasis({ target: other.id, version: merge.version }); mergeButton.current?.focus(); }}>Review updated merge</button>
      </>}
      {other && merge && <>
        {(person.archived || merge.chosen.get('archived') === true) && <p role="alert">{merge.chosen.get('archived') === true ? 'This contact is archived. Merging will keep the surviving contact archived unless you restore it.' : 'This contact is archived. Merging with an active contact will keep the surviving contact active.'}</p>}
        <p>Surviving ID: {merge.id}</p>
        <h3>Assignments that will follow the survivor</h3>
        {!merge.crew.length && !merge.casting.length && <p>No assignments.</p>}
        <ul>
          {merge.casting.map(row => <li key={row.id}>{directory.characters.get(row.characterId ?? '')?.name ?? 'Missing character'} · {row.kind}</li>)}
          {merge.crew.map(row => <li key={row.id}>{row.job} · {directory.byDepartment.get(row.departmentId ?? '')?.name ?? 'Missing department'}</li>)}
        </ul>
        <h3>Resulting fields</h3>
        <dl>{[
          ...mergeFieldMeta,
          ...[...merge.chosen.keys()]
            .filter(key => !mergeFieldMeta.some(([known]) => known === key))
            .map((key): [string, string, (value: unknown) => string] => [key, key, v => String(v ?? 'Blank')]),
        ].filter(([key]) => {
          const left = (person as Record<string, unknown>)[key] ?? person.fields.get(key)?.[0]?.v;
          const right = (other as Record<string, unknown>)[key] ?? other.fields.get(key)?.[0]?.v;
          return left !== right || key === 'archived' || key === 'allowPublicPhone' || key === 'allowPublicEmail';
        }).map(([key, title, format]) => {
          const left = (person as Record<string, unknown>)[key] ?? person.fields.get(key)?.[0]?.v;
          const right = (other as Record<string, unknown>)[key] ?? other.fields.get(key)?.[0]?.v;
          return <div key={key}><dt>{title}</dt><dd>{format(left)} / {format(right)} → {format(merge.chosen.get(key))}</dd></div>;
        })}</dl>
        {merge.resetPublicPhone && <p role="status">Public phone permission will reset to Off because the surviving phone differs from the previously approved phone.</p>}
        {merge.resetPublicEmail && <p role="status">Public email permission will reset to Off because the surviving email differs from the previously approved email.</p>}
      </>}
      {editBlockReason && <p role="alert">{editBlockReason}</p>}
      <button ref={mergeButton} className="btn primary" aria-disabled={mergeBlocked} onClick={() => {
        if (mergeBlocked || !other) return;
        if (run(origin => mergeContacts(doc, contactReplica(), person.id, other.id, origin), 'People merged. Undo is available.')) close();
      }}>Merge people</button>
    </ContactDialog>}
    {canEdit && dialog === 'positions' && <ContactDialog title="Review department order" onClose={close}>
      <p>Refreshing positions keeps this order and makes room between departments.</p>
      <ol>{directory.departments.map(row => <li key={row.id}>{row.name || 'Unnamed department'}</li>)}</ol>
      {positionsUnsynced && <p>{conn?.state !== 'synced' ? 'Reconnect to refresh department positions.' : 'Wait for local changes to sync before refreshing department positions.'}</p>}
      {editBlockReason && !positionsUnsynced && <p role="alert">{editBlockReason}</p>}
      {rankBasis !== departmentOrder(doc).basis && <p role="alert">The order changed while you reviewed it.</p>}
      <button className="btn" onClick={() => setRankBasis(departmentOrder(doc).basis)}>Review current order</button>
      <button className="btn primary" aria-disabled={positionsBlocked} onClick={() => {
        if (positionsBlocked) return;
        if (run(origin => refreshDepartmentPositions(doc, contactReplica(), rankBasis, origin), 'Department positions refreshed')) close();
      }}>Refresh positions</button>
    </ContactDialog>}
    {canEdit && dialog === 'permission' && permission && person && permission.personId === person.id && projectId && <Permission projectId={projectId} allow={permission.allow} field={permission.field === 'allowPublicPhone' ? 'phone' : 'email'}
      stale={isPermissionDialogStale(permission, person)} blockedReason={editBlockReason} close={close}
      confirm={() => {
        if (isPermissionDialogStale(permission, person)) return;
        const writes: RegisterWrite[] = permission.allow
          ? [['ctPeople', person.id, permission.field, true], ['ctPeople', person.id, permissionApprovedField(permission.field), permission.seenValue]]
          : [['ctPeople', person.id, permission.field, false]];
        if (write(writes, permission.notice)) close();
      }} />}
    {dialog === 'export' && <ContactDialog title="Export contact directory" onClose={close}>
      <form onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const format = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ?? 'csv';
        const params = new URLSearchParams();
        for (const key of ['phone', 'email', 'archived']) {
          const value = form.get(key);
          if (typeof value === 'string' && value) params.set(key, value);
        }
        const departments = form.getAll('departments');
        if (departments.length) params.set('departments', JSON.stringify(departments));
        if (form.get('selection') === 'true') params.set('people', JSON.stringify([...selectedPeople.keys()]));
        const link = document.createElement('a');
        link.href = endpoint + format + '?' + params.toString();
        link.download = 'contacts.' + format;
        link.click();
      }}>
        {selectedPeople.size > 0 && <label className="contacts-flag"><input name="selection" type="checkbox" value="true" defaultChecked /> Only selected people ({selectedPeople.size})</label>}
        <label className="contacts-flag"><input name="phone" type="checkbox" value="true" /> Include work phone</label>
        <label className="contacts-flag"><input name="email" type="checkbox" value="true" /> Include work email</label>
        <label className="contacts-flag"><input name="archived" type="checkbox" value="true" /> Include archived contacts</label>
        {directory.departments.length > 0 && <fieldset>
          <legend>Departments</legend>
          <p>Leave all unchecked to include every department.</p>
          {directory.departments.map(row => <label key={row.id} className="contacts-flag">
            <input type="checkbox" name="departments" value={row.id} defaultChecked={row.id === department} /> {row.name}
          </label>)}
        </fieldset>}
        <div className="row wrap contacts-actions"><button className="btn" value="csv">Download CSV</button><button className="btn" value="pdf">Download PDF</button></div>
      </form>
    </ContactDialog>}
  </section>{archiveDialog}</>;
}
