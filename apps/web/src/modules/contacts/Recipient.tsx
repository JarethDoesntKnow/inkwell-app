import { useRef, useState } from 'react';
import { canonicalJson } from '@inkwell/shared/kernel';
import { textHash } from '@inkwell/shared/modules/breakdown';
import { addContactRecord } from '@inkwell/shared/modules/contacts';
import { ContactDialog } from './Dialog.js';
import { useStore } from '../../lib/store.js';
import type { RecipientActionContext } from '../call-sheets/index.js';
import { PersonForm } from './Forms.js';
import { contactGesture } from './history.js';
import { contactReplica, mayEditContacts, useContacts } from './model.js';

export default function Recipient({ context }: { docId: string; context?: unknown }) {
  const action = context as RecipientActionContext | undefined;
  const projectId = useStore(state => state.projectId);
  const { conn, doc, directory } = useContacts(projectId);
  const [mode, setMode] = useState<'compare' | 'create'>();
  const [selection, select] = useState('');
  const [search, setSearch] = useState('');
  const [copy, setCopy] = useState<{ key: string; fields: Record<string, boolean> }>();
  const [error, setError] = useState('');
  const [, setReviewTick] = useState(0);
  const reviewed = useRef<{ doc: typeof doc; version: string } | null>(null);
  const acceptButton = useRef<HTMLButtonElement>(null);
  if (!action || !directory) return null;
  const { row, editable, label } = action;
  const canWriteContacts = editable && !!doc && !!conn && doc === conn.ydoc && mayEditContacts(conn);
  const createBlockReason = !canWriteContacts
    ? (conn?.state === 'offline' && !conn.hasSynced && !conn.cachedSync
      ? 'Contacts are unavailable offline until synced.'
      : 'Contacts are still syncing. Wait for sync to finish before editing.')
    : undefined;
  const publicCard = action.kind === 'public-contact';
  const linked = row.contactId ? directory.byPerson.get(directory.resolution.get(row.contactId) ?? '') : undefined;
  const resolvedSelection = selection ? (directory.resolution.get(selection) ?? selection) : '';
  const person = resolvedSelection ? directory.byPerson.get(resolvedSelection) : undefined;
  const archivedSelected = !!person?.archived;
  const unavailableSelected = !!selection && !person;
  const values = person && !person.archived ? (publicCard ? { label: person.displayName, phone: person.allowPublicPhone ? person.workPhone : '',
    email: person.allowPublicEmail ? person.workEmail : '' } : { displayName: person.displayName, phone: person.workPhone, email: person.workEmail }) : undefined;
  const current = row as unknown as Record<string, unknown>;
  const sourceVersion = canonicalJson([resolvedSelection, person?.aliases, values, person?.archived,
    ['displayName', 'workPhone', 'workEmail', 'archived', ...(publicCard ? ['allowPublicPhone', 'allowPublicEmail', 'publicPhoneApproved', 'publicEmailApproved'] : [])]
      .map(field => person?.fields.get(field)?.map(version => version.operationId)),
    row.id, row.contactId, Object.keys(values ?? {}).map(key => [current[key], action.version(key)]), action.version('contactId')]);
  if (copy && copy.key !== sourceVersion) setCopy(undefined);
  if (mode !== 'compare') {
    reviewed.current = null;
  } else if (doc && canWriteContacts) {
    if (!reviewed.current) reviewed.current = { doc, version: sourceVersion };
    else if (reviewed.current.doc === doc) reviewed.current.version = sourceVersion;
  }
  const staleAfterReplace = mode === 'compare' && !!reviewed.current && !!doc && reviewed.current.doc !== doc && reviewed.current.version !== sourceVersion;
  const checked = (key: string) => copy?.key === sourceVersion && copy.fields[key] === true;
  const matches = directory.people.filter(entry => !entry.archived &&
    (entry.id === resolvedSelection || entry.displayName.toLowerCase().includes(search.toLowerCase())));
  const canAccept = canWriteContacts && !!values && !archivedSelected && !unavailableSelected && !staleAfterReplace;
  const close = () => { reviewed.current = null; setMode(undefined); setError(''); };
  return <div className="row wrap">
    {row.contactId && <span>{linked?.archived ? 'Contact archived' : linked ? 'Linked contact: ' + linked.displayName : 'Contact unavailable'}
      {linked && !linked.archived && (('displayName' in row && row.displayName !== linked.displayName) ||
        row.phone !== (publicCard && !linked.allowPublicPhone ? '' : linked.workPhone) ||
        row.email !== (publicCard && !linked.allowPublicEmail ? '' : linked.workEmail)) && ' · Copied details differ'}
    </span>}
    {editable && <>
      <button className="btn" aria-disabled={!canWriteContacts} onClick={() => {
        if (!canWriteContacts) return;
        reviewed.current = null;
        select(linked && !linked.archived ? linked.id : '');
        setSearch(''); setCopy(undefined); setMode('compare');
      }}>{row.contactId ? 'Compare contact details' : publicCard ? 'Choose contact for card' : 'Link contact'}</button>
      {!publicCard && <button className="btn" aria-disabled={!canWriteContacts} onClick={() => {
        if (canWriteContacts) setMode('create');
      }}>Create linked contact</button>}
    </>}
    {error && <p role="alert">{error}</p>}
    {mode === 'create' && editable && <PersonForm name={'displayName' in row ? row.displayName : ''} blockedReason={createBlockReason} close={close} save={fields => {
      if (!doc || !conn || doc !== conn.ydoc || !mayEditContacts(conn)) return false;
      try {
        let id = '';
        contactGesture(doc, 'directory', origin => { id = addContactRecord(doc, contactReplica(), 'ctPeople', fields, origin); });
        action.accept({ contactId: id });
        return true;
      } catch (error) { setError((error as Error).message); return false; }
    }} />}
    {mode === 'compare' && editable && <ContactDialog title="Compare copied contact details" onClose={close}>
      <label className="field">{label('Search contacts')}<input value={search} onChange={event => setSearch(event.currentTarget.value)} /></label>
      <label className="field">{label('Contact')}<select value={canAccept || staleAfterReplace ? resolvedSelection : ''} onChange={event => {
        reviewed.current = null;
        select(event.currentTarget.value); setCopy(undefined);
      }}>
        <option value="">Choose a contact</option>
        {matches.map(entry => <option key={entry.id} value={entry.id}>{entry.displayName} · {entry.id.slice(0, 8)}</option>)}
      </select></label>
      {archivedSelected && <p role="alert">This contact was archived while you reviewed it. Choose another active contact or close this dialog.</p>}
      {unavailableSelected && <p role="alert">This contact is unavailable. Choose another active contact or close this dialog.</p>}
      {staleAfterReplace && !archivedSelected && !unavailableSelected && <>
        <p role="alert">Contacts were replaced while you reviewed this dialog. Review the updated details before accepting.</p>
        <button className="btn" onClick={() => {
          reviewed.current = { doc, version: sourceVersion };
          setCopy(undefined);
          setReviewTick(n => n + 1);
          acceptButton.current?.focus();
        }}>Review updated contact</button>
      </>}
      {!matches.length && !archivedSelected && !unavailableSelected && <p>No matching active contact.</p>}
      {values && <>
        <dl>{Object.entries(values).map(([key, next]) => <div className="cs-diff" key={key}>
          <dt>{key === 'displayName' || key === 'label' ? 'Name' : key === 'phone' ? 'Work phone' : 'Work email'}</dt>
          <dd>Draft: {String(current[key] || 'Blank')}</dd>
          <dd>Directory: {next || 'Blank'}</dd>
          {current[key] !== next && <dd><label className="contacts-flag"><input type="checkbox" checked={checked(key)} onChange={event =>
            setCopy({ key: sourceVersion, fields: { ...copy?.fields, [key]: event.currentTarget.checked } })} /> Copy {key === 'displayName' || key === 'label' ? 'name' : key}</label></dd>}
        </div>)}</dl>
        {publicCard && <p>Approve the public card separately after reviewing its draft fields.</p>}
      </>}
      <button ref={acceptButton} className="btn primary" aria-disabled={!canAccept} onClick={() => {
        if (!canAccept || staleAfterReplace || !values || !person || !directory.byPerson.has(resolvedSelection) || !doc || !conn || doc !== conn.ydoc || !mayEditContacts(conn)) return;
        const changes = Object.fromEntries(Object.entries(values).filter(([key, next]) => checked(key) && next !== current[key]));
        if (row.contactId !== resolvedSelection && linked?.id !== resolvedSelection) changes.contactId = resolvedSelection;
        if (Object.keys(changes).length) {
          if (publicCard) action.accept({ ...changes, approved: false, approval: null });
          else {
            const snapshot = Object.fromEntries(Object.keys(values).map(key => [key, changes[key] ?? current[key]]));
            action.accept({ ...changes, contactSnapshotHash: textHash(canonicalJson(snapshot)) });
          }
        }
        close();
      }}>Accept selected contact details</button>
    </ContactDialog>}
  </div>;
}
