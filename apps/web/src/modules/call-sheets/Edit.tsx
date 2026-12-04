import { ActionHost } from '../../core/modules/hosts.js';
import type { RecipientActionContext } from './recipient.js';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Doc } from 'yjs';
import { canonicalJson, plainProductionText, productionLimits, registerHasConflict, type RegisterIndex, type RegisterWrite } from '@inkwell/shared/kernel';
import { formatSheetTime, publicContactBasis, sheetText, timeFields, weatherSite, type CallSheet, type RowMap, type WeatherSnapshot } from '@inkwell/shared/modules/call-sheets';
import { CollaborativeTextInput } from '../../kernel/editor/CollaborativeTextInput.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { history as sheetHistory } from './history.js';
import { FieldHistory } from './FieldHistory.js';
import { TextField, TimeField } from './inputs.js';

type Editor = {
  sheet: CallSheet; doc: Doc; registers: ReadonlyMap<string, RegisterIndex>; editable: boolean; mayWrite(): boolean; label(name: string): string;
  edit(writes: RegisterWrite[]): void; add(map: RowMap, values?: Record<string, unknown>): string | undefined;
  move(map: RowMap, id: string, before?: string): void;
};

function Notes({ doc, id, field, body, label, editable, mayWrite, sheet }: Pick<Editor, 'doc' | 'editable' | 'mayWrite' | 'sheet'> &
  { id: string; field: Parameters<typeof sheetText>[1]; body: string; label: string }) {
  const root = sheetText(id, field);
  const text = plainProductionText(doc, root) ?? (editable && !doc.share.has(root) ? doc.getText(root) : null);
  return <label className="field">{label}
    {text ? <CollaborativeTextInput text={text} label={label} max={productionLimits.localNote} editable={mayWrite} readOnly={!editable} history={editable ? sheetHistory(doc, sheet.id) : undefined} /> :
      <span>{body || 'No text'}</span>}
  </label>;
}

const titleCase = (s: string) => s[0].toUpperCase() + s.slice(1);
export function DraftEditor(props: Editor & { forecast(): void; manualWeather(): void }) {
  const { sheet, editable, edit, label, add, move } = props;
  const { registers } = props;
  const version = (map: RowMap, id: string) => (field: string) =>
    registers.get(map)?.get(id)?.get(field)?.map(operation => operation.operationId) ?? [];
  const conflicted = (map: string, id: string, field: string) => registerHasConflict(registers.get(map)?.get(id)?.get(field));
  const fieldVersion = (map: string, id: string, field: string) =>
    canonicalJson(registers.get(map)?.get(id)?.get(field)?.map(operation => operation.operationId) ?? []);
  const [selected, select] = useState<string>();
  const [limit, setLimit] = useState(50);
  const drag = useRef<{ map: RowMap; id: string } | null>(null);
  const selectedRow = sheet.recipients.find(row => row.id === selected);
  const back = useRef<HTMLButtonElement>(null);
  const addRecipient = useRef<HTMLButtonElement>(null);
  const addLocation = useRef<HTMLButtonElement>(null);
  const addContact = useRef<HTMLButtonElement>(null);
  const addControls = { csRecipients: addRecipient, csLocations: addLocation, csPublicContacts: addContact };
  const recipientPrefix = useId();
  const returning = useRef<string | null>(null);
  const selectedId = selectedRow?.id;
  const returnId = selectedId ? recipientPrefix + selectedId : undefined;
  useLayoutEffect(() => {
    if (returnId) back.current?.focus();
    else if (returning.current) {
      const row = document.getElementById(returning.current);
      restoreFocus(row ?? addRecipient.current);
      returning.current = null;
    }
  }, [returnId]);
  const update = (map: RegisterWrite[0], id: string, key: string) => editable ? (value: unknown) => edit([[map, id, key, value]]) : undefined;
  const set = (key: string) => update('csSheets', sheet.id, key);
  const weather = sheet.weather;
  const foldWeather = (summary: string) => {
    if (!sheet.source.date) return;
    const snapshot: WeatherSnapshot = {
      source: 'manual', provider: null, observedAt: null, fetchedAt: null, forecastDate: sheet.source.date,
      timezone: sheet.source.timezone, summary, lowC: weather?.source === 'manual' ? weather.lowC : null,
      highC: weather?.source === 'manual' ? weather.highC : null,
      precipProbability: weather?.source === 'manual' ? weather.precipProbability : null,
      windKph: weather?.source === 'manual' ? weather.windKph : null, attribution: '', stale: false,
    };
    edit([['csSheets', sheet.id, 'weather', snapshot], ['csSheets', sheet.id, 'weatherMode', 'manual'], ['csSheets', sheet.id, 'weatherSite', weatherSite(sheet)]]);
  };
  const reorder = (map: keyof typeof addControls, rows: { id: string }[], index: number, name: string) => <div className="row wrap">
    <button className="btn" aria-label={label('Move earlier: ' + name)} aria-disabled={index === 0}
      onClick={() => { if (index) move(map, rows[index].id, rows[index - 1].id); }}>Move earlier</button>
    <button className="btn" aria-label={label('Move later: ' + name)} aria-disabled={index === rows.length - 1}
      onClick={() => { if (index < rows.length - 1) move(map, rows[index].id, rows[index + 2]?.id); }}>Move later</button>
    <button className="btn" data-remove-row aria-label={label('Remove ' + name)} onClick={event => {
      if (!props.mayWrite()) return;
      focusAfterRowRemoval(event.currentTarget, '[data-sheet-row]', '[data-remove-row]', addControls[map].current);
      update(map, rows[index].id, 'exists')?.(false);
      if (selected === rows[index].id) select(undefined);
    }}>Remove</button>
  </div>;
  const dragProps = (map: RowMap, id: string) => ({
    'data-sheet-row': true,
    draggable: editable,
    onDragStart: (event: React.DragEvent) => { drag.current = { map, id }; event.dataTransfer.setData('text/plain', 'Call sheet row'); },
    onDragEnd: () => { drag.current = null; },
    onDragOver: (event: React.DragEvent) => { if (drag.current?.map === map) event.preventDefault(); },
    onDrop: (event: React.DragEvent) => {
      if (drag.current?.map !== map) return;
      event.preventDefault();
      move(map, drag.current.id, id);
      drag.current = null;
    },
  });
  return <div className="cs-editor">
    <section>
      <h2>Call details</h2>
      <TextField label={label('Title')} value={sheet.title} conflicted={conflicted('csSheets', sheet.id, 'title')} fieldVersion={fieldVersion('csSheets', sheet.id, 'title')} save={set('title')} />
      <TimeField label={label('General call')} value={sheet.generalCall} conflicted={conflicted('csSheets', sheet.id, 'generalCall')} fieldVersion={fieldVersion('csSheets', sheet.id, 'generalCall')} save={set('generalCall')} />
      <Notes {...props} id={sheet.id} field="notices" body={sheet.notices} label={label('Public notices')} />
      <Notes {...props} id={sheet.id} field="privateNotes" body={sheet.privateNotes} label={label('Private production notes')} />
      <FieldHistory doc={props.doc} map="csSheets" id={sheet.id} fields={registers.get('csSheets')?.get(sheet.id)} resolve={editable ? (field, value) => edit([['csSheets', sheet.id, field, value]]) : undefined} />
    </section>
    <section>
      <h2>Recipients</h2>
      <p className="muted">Project members can read phone numbers and emails entered here.</p>
      {selectedRow ? <div key={selectedRow.id} className="cs-detail">
        <button className="btn" ref={back} onClick={() => { returning.current = returnId ?? null; select(undefined); }}>Back to recipients</button>
        <h3>{selectedRow.displayName || selectedRow.job || 'Crew recipient'}</h3>
        <TextField label={label('Recipient name')} value={selectedRow.displayName} conflicted={conflicted('csRecipients', selectedRow.id, 'displayName')} fieldVersion={fieldVersion('csRecipients', selectedRow.id, 'displayName')} save={update('csRecipients', selectedRow.id, 'displayName')} />
        <TextField label={label('Department')} value={selectedRow.department} conflicted={conflicted('csRecipients', selectedRow.id, 'department')} fieldVersion={fieldVersion('csRecipients', selectedRow.id, 'department')} save={update('csRecipients', selectedRow.id, 'department')} />
        <TextField label={label('Job')} value={selectedRow.job} conflicted={conflicted('csRecipients', selectedRow.id, 'job')} fieldVersion={fieldVersion('csRecipients', selectedRow.id, 'job')} save={update('csRecipients', selectedRow.id, 'job')} />
        <TextField label={label('Recipient phone')} value={selectedRow.phone} type="tel" max={2000} conflicted={conflicted('csRecipients', selectedRow.id, 'phone')} fieldVersion={fieldVersion('csRecipients', selectedRow.id, 'phone')} save={update('csRecipients', selectedRow.id, 'phone')} />
        <TextField label={label('Recipient email')} value={selectedRow.email} type="email" max={2000} conflicted={conflicted('csRecipients', selectedRow.id, 'email')} fieldVersion={fieldVersion('csRecipients', selectedRow.id, 'email')} save={update('csRecipients', selectedRow.id, 'email')} />
        <ActionHost slot="callsheets.recipient-actions" docId={sheet.id} context={{
          kind: 'recipient', row: selectedRow, editable, label, version: version('csRecipients', selectedRow.id),
          accept(values) { edit(Object.entries(values).map(([field, value]) => ['csRecipients', selectedRow.id, field, value])); },
        } satisfies RecipientActionContext} />
        {timeFields.map(field => <TimeField key={field} label={label(titleCase(field))} value={selectedRow[field]}
          conflicted={conflicted('csRecipients', selectedRow.id, field)}
          fieldVersion={fieldVersion('csRecipients', selectedRow.id, field)}
          save={update('csRecipients', selectedRow.id, field)} inherited={field === 'call' ? 'Inherits general call · ' + formatSheetTime(sheet.generalCall, sheet.source) : undefined} />)}
        <Notes {...props} id={selectedRow.id} field="instructions" body={selectedRow.instructions} label={label('Recipient instructions')} />
        <FieldHistory doc={props.doc} map="csRecipients" id={selectedRow.id} fields={registers.get('csRecipients')?.get(selectedRow.id)} resolve={editable ? (field, value) => edit([['csRecipients', selectedRow.id, field, value]]) : undefined} />
      </div> : <>
        {editable && <button ref={addRecipient} className="btn" aria-disabled={sheet.recipients.length >= 500} onClick={() => {
          if (sheet.recipients.length >= 500) return;
          const id = add('csRecipients');
          if (id) { setLimit(Math.max(limit, sheet.recipients.length + 1)); select(id); }
        }}>Add crew recipient</button>}
        {!sheet.recipients.length && <p>No recipients yet.</p>}
        <ul className="cs-rows">{sheet.recipients.slice(0, limit).map((row, index) => {
          const name = row.displayName || (row.department === 'Cast' ? 'Casting not assigned' : 'Unnamed crew');
          return <li key={row.id} {...dragProps('csRecipients', row.id)}>
            <button id={recipientPrefix + row.id} className="btn" onClick={() => select(row.id)}>{name}{row.job && ' · ' + row.job}</button>
            <span>{formatSheetTime(row.call ?? sheet.generalCall, sheet.source)}{row.call ? '' : ' · general call'}</span>
            {editable && reorder('csRecipients', sheet.recipients, index, name + ' ' + (index + 1))}
          </li>;
        })}</ul>
        {sheet.recipients.length > limit && <button className="btn" onClick={() => setLimit(limit + 50)}>Show more recipients</button>}
      </>}
    </section>
    <section>
      <h2>Operational locations</h2>
      {editable && <button ref={addLocation} className="btn" onClick={() => add('csLocations')}>Add location</button>}
      {sheet.locations.map((row, index) => <fieldset key={row.id} {...dragProps('csLocations', row.id)}>
        <legend>{row.label || 'Location ' + (index + 1)}</legend>
        <label className="field">Kind<select value={row.kind} disabled={!editable}
          onChange={event => update('csLocations', row.id, 'kind')?.(event.currentTarget.value)}>
          <option value="set">Set</option><option value="base">Base camp</option><option value="parking">Parking</option>
          <option value="hospital">Hospital</option><option value="other">Other</option>
        </select></label>
        {(['label', 'address', 'directions', 'phone'] as const).map(field => <TextField key={field} label={label(titleCase(field) + ' ' + (index + 1))}
          value={row[field]} max={field === 'label' ? 120 : 2000} conflicted={conflicted('csLocations', row.id, field)} fieldVersion={fieldVersion('csLocations', row.id, field)} save={update('csLocations', row.id, field)} />)}
        {editable && reorder('csLocations', sheet.locations, index, 'location ' + (index + 1))}
      </fieldset>)}
    </section>
    <section>
      <h2>Public production contacts</h2>
      {editable && <button ref={addContact} className="btn" onClick={() => add('csPublicContacts')}>Add production contact</button>}
      {sheet.publicContacts.map((row, index) => <fieldset key={row.id} {...dragProps('csPublicContacts', row.id)}>
        <legend>{row.label || 'Contact ' + (index + 1)}</legend>
        {(['label', 'phone', 'email'] as const).map(field => <TextField key={field} label={label('Contact ' + (index + 1) + ' ' + field)}
          value={row[field]} max={field === 'label' ? 120 : 2000} conflicted={conflicted('csPublicContacts', row.id, field)} fieldVersion={fieldVersion('csPublicContacts', row.id, field)} save={update('csPublicContacts', row.id, field)} />)}
        <label className="row"><input type="checkbox" checked={row.approved} aria-disabled={!editable}
          onClick={event => { if (!editable) event.preventDefault(); }}
          onKeyDown={event => { if (!editable && (event.key === ' ' || event.key === 'Enter')) event.preventDefault(); }}
          onChange={event => {
            if (!editable) return;
            const approved = event.currentTarget.checked;
            edit([['csPublicContacts', row.id, 'approved', approved], ['csPublicContacts', row.id, 'approval',
              approved ? { label: row.label, phone: row.phone, email: row.email, basis: publicContactBasis(registers.get('csPublicContacts')!, row.id) } : null]]);
          }} />Approve these details for public links</label>
        <ActionHost slot="callsheets.recipient-actions" docId={sheet.id} context={{
          kind: 'public-contact', row, editable, label, version: version('csPublicContacts', row.id),
          accept(values) { edit(Object.entries(values).map(([field, value]) => ['csPublicContacts', row.id, field, value])); },
        } satisfies RecipientActionContext} />
        {editable && reorder('csPublicContacts', sheet.publicContacts, index, 'contact ' + (index + 1))}
      </fieldset>)}
    </section>
    <section>
      <h2>Weather</h2>
      {weather && <p>{weather.summary} · {weather.forecastDate} · {weather.timezone}{weather.stale ? ' · Stale' : ''}</p>}
      {!sheet.source.date && <p>Set the shoot date to enter weather.</p>}
      <TextField label={label('Manual weather')} value={weather?.source === 'manual' ? weather.summary : ''} max={2000}
        conflicted={conflicted('csSheets', sheet.id, 'weather')} fieldVersion={fieldVersion('csSheets', sheet.id, 'weather')}
        save={editable && sheet.source.date ? foldWeather : undefined} />
      {editable && <div className="row wrap">
        <button className="btn" aria-disabled={!sheet.source.date} onClick={() => { if (sheet.source.date) props.manualWeather(); }}>Manual weather details…</button>
        <button className="btn" aria-disabled={!sheet.source.date} onClick={() => { if (sheet.source.date) props.forecast(); }}>Fetch forecast…</button>
        <button className="btn" onClick={() => edit([['csSheets', sheet.id, 'weatherMode', 'unavailable'], ['csSheets', sheet.id, 'weather', null]])}>Use unavailable</button>
      </div>}
    </section>
  </div>;
}
