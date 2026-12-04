import { RecoveredProductionText } from '../../kernel/ui/RecoveredProductionText.js';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canonicalJson, type RegisterWrite } from '@inkwell/shared/kernel';
import { addSheetRow, dayDiff, daySource, draftDigest, editCallSheet, moveSheetRow, publicCallSheet,
  refreshCallSheet, weatherSite, type CallSheet, type RowMap } from '@inkwell/shared/modules/call-sheets';
import type { ViewContext } from '../../core/modules/api.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { api } from '../../lib/api.js';
import { PaneContext, usePaneLabel } from '../../lib/pane.js';
import { findLeaf, useStore } from '../../lib/store.js';
import { DraftEditor } from './Edit.js';
import { ManualWeatherDialog, PublishDialog, RefreshDialog, ShareDialog, WeatherDialog } from './Dialogs.js';
import { sheetGesture } from './history.js';
import { mayEdit, sheetReplica, useCallSheets, useDaySources } from './model.js';
import { openRelease, openSheet, type SheetPayload } from './navigation.js';
import { SheetPreview } from './Preview.js';
import { publishDraftVersion } from './version.js';
import './call-sheets.css';

type Release = { id: string; sheetId: string; revision: number; createdAt: number; copied: boolean; archived: boolean };
const commands = new Map<string, Record<'previewrecipient' | 'publish', () => void>>();
export function runSheetCommand(command: 'previewrecipient' | 'publish') {
  const state = useStore.getState(), tab = findLeaf(state.layout, state.activeLeaf)?.active;
  if (tab) commands.get(tab)?.[command]();
}

export default function View(ctx: ViewContext<SheetPayload>) {
  return ctx.payload.releaseId ? <ReleaseView key={ctx.payload.releaseId} {...ctx} releaseId={ctx.payload.releaseId} /> :
    <DraftView key={ctx.payload.sheetId ?? 'list'} {...ctx} />;
}

function PreviewPanel({ sheet, revision, label, selected, choose }: {
  sheet: CallSheet; revision: number | null; label(name: string): string; selected: string; choose?(id: string): void;
}) {
  const view = publicCallSheet(sheet, revision, (choose && selected) || null) ?? publicCallSheet(sheet, revision, null)!;
  return <section className="cs-preview-panel" aria-label={label('Preview')}>
    <h2>Preview</h2>
    {choose && <label className="field">{label('Preview projection')}<select value={view.recipient ? selected : ''} onChange={event => choose(event.currentTarget.value)}>
      <option value="">General</option>
      {sheet.recipients.map(row => <option key={row.id} value={row.id}>{row.displayName || 'Casting not assigned'}{row.job ? ' · ' + row.job : ''}</option>)}
    </select></label>}
    <SheetPreview view={view} />
  </section>;
}

function DraftView({ payload, projectId, canEdit }: ViewContext<SheetPayload>) {
  const pane = useContext(PaneContext);
  const label = usePaneLabel();
  const { conn, doc, projection, version } = useCallSheets(projectId);
  const sheet = projection?.sheets.find(item => item.id === payload.sheetId);
  const { day, dayVersion, checking } = useDaySources(projectId, conn, version, sheet?.dayId);
  const [surface, setSurface] = useState<'edit' | 'preview'>('edit');
  const [dialog, setDialog] = useState<'refresh' | 'weather' | 'manual-weather' | 'publish'>();
  const [recipient, setRecipient] = useState('');
  const [releases, setReleases] = useState<Release[]>([]);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  const print = useRef<HTMLDivElement>(null);
  const retries = useRef<{ draftHash: string; key: string } | null>(null);
  const endpoint = 'projects/' + encodeURIComponent(projectId ?? '') + '/callsheets';
  const path = endpoint + '/' + encodeURIComponent(payload.sheetId ?? '');
  const editable = canEdit && mayEdit(conn) && sheet?.status === 'draft';
  const synced = !!conn && conn.state === 'synced' && conn.provider.isSynced && !conn.provider.hasUnsyncedChanges;
  const diff = sheet && day ? dayDiff(sheet, day) : undefined;
  useEffect(() => {
    if (!payload.sheetId || !projectId || (conn?.state !== 'synced' && conn?.state !== 'readonly')) return;
    let active = true;
    api<{ releases: Release[] }>(path + '/releases')
      .then(data => { if (active) setReleases(data.releases); })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [conn?.state, path, payload.sheetId, projectId]);
  useLayoutEffect(() => {
    if (!pane || !sheet) return;
    const actions = { previewrecipient: () => {
      setSurface('preview');
      requestAnimationFrame(() => document.getElementById('call-sheet-preview-' + pane.tab.id)?.querySelector('select')?.focus());
    }, publish: () => { if (editable && synced && day) setDialog('publish'); } };
    const id = pane.tab.id;
    commands.set(id, actions);
    return () => { if (commands.get(id) === actions) commands.delete(id); };
  }, [pane, sheet, editable, synced, day]);
  if (!doc || !projection) return <section className="cs-shell"><h1>Call Sheets</h1><p role="status">Loading call sheets…</p></section>;
  if (!sheet) return <section className="cs-shell">
    <h1>Call Sheets</h1>
    <RecoveredProductionText entries={projection.recoveryText} />
    {payload.sheetId && <p role="status">{conn?.state === 'connecting' ? 'Loading draft…' : 'This draft is unavailable.'}</p>}
    <p>Open a shoot day in Shooting Schedule to create a draft.</p>
    {conn?.provider.isSynced && <a href={'/api/' + endpoint + '/archive'}>Download private Call Sheets archive</a>}
    <ul className="cs-rows">{projection.sheets.filter(item => item.status === 'draft').map(item =>
      <li key={item.id}><button className="btn" onClick={() => openSheet(item.id)}>{item.title || 'Untitled call sheet'}</button></li>)}</ul>
  </section>;
  const mayWrite = () => editable && mayEdit(conn);
  const run = <T,>(action: (origin: symbol) => T) => {
    if (!mayWrite()) return undefined;
    setError('');
    try {
      let result: T | undefined;
      sheetGesture(doc, sheet.id, origin => { result = action(origin); });
      return result;
    } catch (error) { setError((error as Error).message); return undefined; }
  };
  const edit = (writes: RegisterWrite[]) => run(origin => editCallSheet(doc, sheetReplica(), writes, origin));
  const add = (map: RowMap, values?: Record<string, unknown>) => run(origin => addSheetRow(doc, sheetReplica(), sheet.id, map, values, origin));
  const move = (map: RowMap, id: string, before?: string) => run(origin => moveSheetRow(doc, sheetReplica(), sheet.id, map, id, before, origin));
  const warnings = [...sheet.warnings, ...(diff?.stale ? ['The shoot day changed since this draft was captured.'] : []),
    ...(!checking && !day ? ['The linked shoot day is unavailable.'] : [])];
  const uniqueWarnings = [...new Set(warnings)];
  const close = () => setDialog(undefined);
  const sheetVersions = (keys: string[]) => keys.map(key =>
    projection.registers.get('csSheets')?.get(sheet.id)?.get(key)?.map(version => version.operationId));
  return <section className="cs-shell" aria-label={label('Call sheet draft')}>
    <header className="cs-header">
      <div><h1>{sheet.title || 'Untitled call sheet'}</h1>
        <p className="muted">{sheet.status === 'archived' ? 'Archived draft' : 'Draft'} · {checking ? 'Checking day source…' : diff?.stale ? 'Stale day source' : day ? 'Day source current' : 'Day source unavailable'}
          {conn?.state === 'offline' ? ' · Offline' : editable && !synced ? ' · Waiting for sync' : ''}</p></div>
      <div className="row wrap">
        {editable && <button className="btn" aria-disabled={!day} onClick={() => { if (day) setDialog('refresh'); }}>Refresh from day…</button>}
        {editable && <button className="btn primary" aria-disabled={!synced || !day} onClick={() => { if (synced && day) setDialog('publish'); }}>Publish…</button>}
        <button className="btn" onClick={() => {
          if (!print.current) return;
          print.current.classList.add('cs-print-active');
          try { window.print(); } finally { print.current.classList.remove('cs-print-active'); }
        }}>Print draft</button>
        {conn?.provider.isSynced && <a className="btn" href={'/api/' + path + '/export/pdf'}>Full production draft PDF</a>}
      </div>
    </header>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    <RecoveredProductionText entries={projection.recoveryText} />
    {projection.invalid > 0 && <p role="status">Some Call Sheets fields need repair.</p>}
    {!!uniqueWarnings.length && <ul className="cs-warnings" aria-label={label('Draft warnings')}>{uniqueWarnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
    <nav className="cs-surface" aria-label={label('Draft sections')}>
      <button className="btn" aria-pressed={surface === 'edit'} onClick={() => setSurface('edit')}>Edit</button>
      <button className="btn" aria-pressed={surface === 'preview'} onClick={() => setSurface('preview')}>Preview</button>
    </nav>
    <div className="cs-layout" data-surface={surface}>
      <aside className="cs-source">
        <h2>Day source</h2>
        <p>{sheet.source.dayLabel} · {sheet.source.date ?? 'Date not set'}</p>
        <p>{sheet.source.timezone}{sheet.source.unit && ' · ' + sheet.source.unit}</p>
        <p>{sheet.source.primaryLocation?.name}{sheet.source.primaryLocation?.address && ' · ' + sheet.source.primaryLocation.address}</p>
        <details><summary>{sheet.source.scenes.length} active scenes</summary>
          <ol>{sheet.source.scenes.slice(0, 100).map(scene => <li key={scene.stripId}>{scene.number} {scene.heading}</li>)}</ol>
        </details>
        <h2>Releases</h2>
        {releases.length ? <ul className="cs-rows">{releases.map(release => <li key={release.id}>
          <button className="btn" onClick={() => openRelease(sheet.id, release.id)}>Release {release.revision}{release.copied ? ' · Copied history' : ''}{release.archived ? ' · Archived' : ''}</button>
        </li>)}</ul> : <p>No releases available.</p>}
        {conn?.provider.isSynced && <div className="cs-downloads">
          <a href={'/api/' + path + '/export/recipients.csv'}>Recipient calls CSV</a>
          <a href={'/api/' + path + '/export/recipients.csv?personal=true'}>Recipient calls CSV with personal details</a>
          <a href={'/api/' + path + '/export/locations.csv'}>Locations CSV</a>
        </div>}
      </aside>
      <div className="cs-edit-panel">
        <DraftEditor sheet={sheet} doc={doc} registers={projection.registers} editable={editable} mayWrite={mayWrite} label={label} edit={edit} add={add} move={move}
          manualWeather={() => setDialog('manual-weather')}
          forecast={() => {
            if (conn?.state === 'offline' || !navigator.onLine) { setError('The forecast is unavailable offline. Use saved or manual weather.'); return; }
            setDialog('weather');
          }} />
      </div>
      <div className="cs-preview-wrap" id={'call-sheet-preview-' + pane?.tab.id}>
        <PreviewPanel sheet={sheet} revision={null} label={label} selected={recipient} choose={canEdit ? setRecipient : undefined} />
      </div>
    </div>
    {createPortal(<div ref={print} className="cs-print"><h1>{sheet.title} · DRAFT</h1>
      <SheetPreview view={publicCallSheet(sheet, null, (canEdit && recipient) || null) ?? publicCallSheet(sheet, null, null)!} />
    </div>, document.body)}
    {canEdit && dialog === 'refresh' && createPortal(<RefreshDialog sheet={sheet} day={day} version={canonicalJson([dayVersion, sheetVersions(['source', 'generalCall'])])} close={close} save={choices => {
      if (!day) return;
      run(origin => refreshCallSheet(doc, sheetReplica(), sheet, day, choices, origin));
      close(); setMessage('Selected day changes applied to the draft.');
    }} />, document.body)}
    {canEdit && dialog === 'manual-weather' && createPortal(<ManualWeatherDialog sheet={sheet} close={close} save={snapshot => {
      edit([['csSheets', sheet.id, 'weather', snapshot], ['csSheets', sheet.id, 'weatherMode', 'manual'],
        ['csSheets', sheet.id, 'weatherSite', weatherSite(sheet)]]);
      close(); setMessage('Manual weather saved in the draft.');
    }} />, document.body)}
    {canEdit && dialog === 'weather' && createPortal(<WeatherDialog sheet={sheet} day={day} version={canonicalJson([dayVersion, sheetVersions(['source', 'weather', 'weatherMode', 'weatherSite'])])} endpoint={endpoint} close={close} accept={snapshot => {
      if (!day || !mayWrite()) return;
      const site = weatherSite({ ...sheet, source: daySource(day) });
      edit([['csSheets', sheet.id, 'weather', snapshot], ['csSheets', sheet.id, 'weatherMode', 'provider'], ['csSheets', sheet.id, 'weatherSite', site]]);
      close(); setMessage('Forecast saved in the draft.');
    }} />, document.body)}
    {canEdit && dialog === 'publish' && createPortal(<PublishDialog warnings={uniqueWarnings}
      version={publishDraftVersion(sheet, dayVersion, uniqueWarnings)} ready={!!day && !checking && synced && editable} close={close} publish={async acknowledge => {
      if (!day || checking || !mayWrite() || conn?.state !== 'synced' || conn.provider.hasUnsyncedChanges) throw new Error('Wait for the draft to sync before publishing.');
      const draftHash = await draftDigest(sheet);
      if (retries.current?.draftHash !== draftHash) retries.current = { draftHash, key: crypto.randomUUID() };
      const { release } = await api<{ release: Release }>(path + '/publish', { body: {
        key: retries.current.key, draftHash, dayHash: daySource(day).sourceHash, acknowledge,
      } });
      retries.current = null;
      setReleases(items => [release, ...items.filter(item => item.id !== release.id)]);
      close(); setMessage('Release ' + release.revision + ' published outside draft history.');
      openRelease(sheet.id, release.id);
    }} />, document.body)}
  </section>;
}

function ReleaseView({ projectId, releaseId, canEdit }: ViewContext<SheetPayload> & { releaseId: string }) {
  const label = usePaneLabel();
  const [data, setData] = useState<{ release: Release; sheet: CallSheet }>();
  const [recipient, setRecipient] = useState('');
  const [dialog, setDialog] = useState<'links' | 'archive'>();
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState('');
  const endpoint = 'projects/' + encodeURIComponent(projectId ?? '') + '/callsheets/releases/' + encodeURIComponent(releaseId);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    api<{ release: Release; sheet: CallSheet }>(endpoint + '/snapshot').then(value => { if (active) setData(value); })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [endpoint, projectId]);
  const release = data?.release, sheet = data?.sheet;
  if (!release || !sheet) return <section className="cs-shell"><h1>Call sheet release</h1><p role={error ? 'alert' : 'status'}>{error || 'Loading release…'}</p></section>;
  const close = () => setDialog(undefined);
  const canShare = canEdit && !release.copied && !release.archived;
  const pdf = canEdit && recipient ? '/recipient/' + encodeURIComponent(recipient) + '/pdf' : '/general.pdf';
  return <section className="cs-shell" aria-label={label('Call sheet release')}>
    <header className="cs-header"><div><h1>{sheet.title}</h1><p>Release {release.revision}{release.copied ? ' · Copied history' : ''}{release.archived ? ' · Archived' : ''}</p></div>
      <div className="row wrap">
        <button className="btn" onClick={() => openSheet(sheet.id)}>Open draft</button>
        <a className="btn" href={'/api/' + endpoint + pdf}>Download preview PDF</a>
        <a className="btn" href={'/api/' + endpoint + '/pdf'}>Full production PDF</a>
        {canShare && <button className="btn" onClick={() => setDialog('links')}>Manage links…</button>}
        {canShare && <button className="btn" onClick={() => setDialog('archive')}>Archive release…</button>}
      </div>
    </header>
    {error && !dialog && <p role="alert">{error}</p>}
    <PreviewPanel sheet={sheet} revision={release.revision} label={label} selected={recipient} choose={canEdit ? setRecipient : undefined} />
    {canShare && dialog === 'links' && createPortal(<ShareDialog sheet={sheet} endpoint={endpoint + '/grants'} close={close} />, document.body)}
    {canShare && dialog === 'archive' && createPortal(<ModalFrame title="Archive release" onClose={close}
      foot={<button className="btn" aria-disabled={archiving} onClick={async () => {
        if (archiving) return;
        setArchiving(true); setError('');
        try { await api(endpoint, { method: 'DELETE' }); setData({ sheet, release: { ...release, archived: true } }); close(); }
        catch (error) { setError((error as Error).message); }
        finally { setArchiving(false); }
      }}>Archive and revoke links</button>}>
      <p>Archiving keeps the release in project history and revokes its links. This action is outside draft undo.</p>
      {error && <p role="alert">{error}</p>}
    </ModalFrame>, document.body)}
  </section>;
}
