import { RecoveredProductionText } from '../../kernel/ui/RecoveredProductionText.js';
import { ActionHost } from '../../core/modules/hosts.js';
import { shareDisclosure } from '@inkwell/shared/kernel';
import { scheduleShareFields } from '@inkwell/shared/modules/shooting-schedule';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type DragEvent } from 'react';
import { canonicalJson, plainProductionText, canonicalName, isTimeZone, productionLimits, registerHasConflict, type FieldVersion, type LocalTime, type RegisterWrite } from '@inkwell/shared/kernel';
import {
  readScheduleRegisters, field, addScheduleBanner, addScheduleScene, createSchedule, createShootDay, currentDayOrder, allocationWarning, daySummary, scheduleDayFacts, editSchedule, moveScheduleStrips,
  moveShootDay, projectSchedule, respaceShootDay, reviewScheduleStrips, scheduleDate, scheduleLocations, scheduleNoteRoot,
  schedulePages, scheduleStripName, sceneRefKey, setScheduleScripts, validateDayCall,
  type BannerKind, type ScheduleScene, type ScheduleSource, type ScheduleStrip, type ShootDay,
} from '@inkwell/shared/modules/shooting-schedule';
import type { ViewContext } from '../../core/modules/api.js';
import { openModal, openView } from '../../core/modules/navigation.js';
import { CollaborativeTextInput } from '../../kernel/editor/CollaborativeTextInput.js';
import { sourceReady, useDoc } from '../../kernel/sync/index.js';
import { PaneContext, usePaneLabel } from '../../lib/pane.js';
import { allLeaves, saveLayout, useStore } from '../../lib/store.js';
import { useScheduleActions } from './actions.js';
import { mayEditSchedule, ScheduleScript, scheduleReplica } from './data.js';
import { DayChoice, DayFields, dayValues, formText, ScheduleForm, ScheduleModal, textField } from './Forms.js';
import { formatOrdinalPosition, humanFieldLabel } from '../../kernel/ui/ConflictResolution.js';
import { FieldHistory } from './FieldHistory.js';
import { history, scheduleGesture } from './history.js';
import type { SchedulePayload } from './types.js';
import './schedule.css';

type SeenFields = ReadonlyMap<string, { version: string; conflicted: boolean }>;
const fieldOpsVersion = (versions: readonly FieldVersion[] | undefined) =>
  canonicalJson(versions?.map(version => version.operationId) ?? []);
function snapshotFields(fields: ReadonlyMap<string, FieldVersion[]> | undefined, keys: readonly string[]): SeenFields {
  return new Map(keys.map(key => {
    const versions = fields?.get(key);
    return [key, { version: fieldOpsVersion(versions), conflicted: registerHasConflict(versions) }];
  }));
}

type Dialog =
  | { kind: 'schedule' | 'export' }
  | { kind: 'review'; ids: string[] }
  | { kind: 'scripts'; selected: ReadonlySet<string> }
  | { kind: 'day'; day?: ShootDay; seenFields?: SeenFields }
  | { kind: 'move'; ids: string[] }
  | { kind: 'scene'; scene: ScheduleScene; segment?: boolean }
  | { kind: 'banner'; day: ShootDay }
  | { kind: 'reassign'; strip: ScheduleStrip }
  | { kind: 'allocation'; strip: ScheduleStrip; seenFields?: SeenFields }
  | { kind: 'reorder'; day: ShootDay; preview: ReturnType<typeof currentDayOrder> };
type Drag = { stripIds: string[] } | { scene: ScheduleScene };
const noDocs: { id: string; name: string; kind: string }[] = [];

export default function ScheduleView({ payload, projectId, canEdit }: ViewContext<SchedulePayload>) {
  const pane = useContext(PaneContext);
  const label = usePaneLabel('Schedule');
  const unique = useId();
  const conn = useDoc(projectId ? 'project:' + projectId : null);
  const doc = conn?.ydoc;
  const documents = useStore(s => s.projects.find(p => p.id === projectId)?.documents) ?? noDocs;
  const scripts = useMemo(() => documents.filter(doc => doc.kind === 'script'), [documents]);
  const [sources, setSources] = useState(new Map<string, ScheduleSource>());
  const setSource = useCallback((id: string, source: ScheduleSource | null) => setSources(previous => {
    if (!source && !previous.has(id)) return previous;
    const next = new Map(previous);
    if (source) next.set(id, source);
    else next.delete(id);
    return next;
  }), []);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!doc) return;
    doc.on('update', refresh);
    refresh();
    return () => { doc.off('update', refresh); };
  }, [doc]);
  const catalogReady = !!projectId && sourceReady(conn) && documents !== noDocs;
  const projectSources = useMemo(() => {
    const available = new Map(scripts.map(script => [script.id, sources.get(script.id) ?? { name: script.name }]));
    if (doc && catalogReady) {
      const index = readScheduleRegisters(doc).maps.get('scScheduleScripts')!;
      for (const id of index.keys()) {
        const docId = field<string>(index, id, 'docId');
        if (docId && !available.has(docId)) available.set(docId, { name: 'Deleted script', gone: true });
      }
    }
    return available;
  }, [sources, scripts, doc, revision, catalogReady]);
  const projection = useMemo(() => doc ? projectSchedule(doc, projectSources) : null, [doc, projectSources, revision]);
  const boards = projection?.boards ?? [];
  const selectedDay = payload.dayId ? projection?.days.find(day => day.id === payload.dayId) : undefined;
  const boardId = payload.scheduleId || selectedDay?.scheduleId;
  const board = boardId ? boards.find(board => board.id === boardId) : boards[0];
  const liveDays = board?.days.filter(day => day.live) ?? [];
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [checked, setChecked] = useState(new Set<string>());
  const [filters, setFilters] = useState({ script: '', intExt: '', location: '', time: '', cast: '' });
  type Surface = 'board' | 'tray' | 'details';
  const [{ surface, id: focusId, restore }, setSection] = useState<{ surface: Surface; id?: string; restore?: HTMLElement }>({ surface: 'board' });
  const sections = useRef<Record<Surface, HTMLElement | null>>({ board: null, tray: null, details: null });
  const detailsOpener = useRef<{ surface: 'board' | 'tray'; element?: HTMLElement }>({ surface: 'board' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const receipt = useRef(new Map<string, string>());
  useEffect(() => {
    if (!projection) return;
    const received = new Date().toLocaleString();
    for (const map of projection.registers.values()) for (const fields of map.values()) {
      for (const versions of fields.values()) for (const version of versions) {
        if (!receipt.current.has(version.operationId)) receipt.current.set(version.operationId, received);
      }
    }
  }, [projection]);
  const [limit, setLimit] = useState(100);
  const root = useRef<HTMLElement>(null);
  const focused = useRef(new Map<string, HTMLButtonElement>());
  const focusRequested = useRef(false);
  useLayoutEffect(() => {
    if (!focusRequested.current) return;
    focusRequested.current = false;
    const section = sections.current[surface];
    const item = focusId ? focused.current.get(focusId) : restore;
    const target = surface === 'details' ? section?.querySelector<HTMLElement>('h2') : section;
    (item && (section?.contains(item) || (item === restore && root.current?.contains(item))) ? item : target ?? root.current)?.focus();
  });
  const lastBoard = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (lastBoard.current === board?.id) return;
    lastBoard.current = board?.id;
    setChecked(new Set());
    setLimit(100);
  }, [board?.id]);
  const editable = canEdit && mayEditSchedule(conn);
  const activeStrip = board?.strips.find(strip => strip.id === payload.stripId);
  const activeDay = board?.days.find(day => day.id === (activeStrip?.placement?.parentId ?? payload.dayId));
  const locationChoices = useMemo(() => doc ? scheduleLocations(doc) : [], [doc, revision]);
  const editableNow = () => canEdit && mayEditSchedule(conn);
  function updatePane(change: Partial<SchedulePayload>) {
    if (!pane) return;
    const state = useStore.getState(), layout = structuredClone(state.layout);
    const tab = allLeaves(layout).find(leaf => leaf.id === pane.leafId)?.tabs.find(tab => tab.id === pane.tab.id);
    if (!tab) return;
    tab.payload = { ...payload, ...change };
    useStore.setState({ layout });
    saveLayout(state.projectId, layout);
  }

  function run(scope: string, task: (origin: symbol) => void) {
    if (!doc || !editableNow()) throw new Error('You cannot edit this schedule.');
    scheduleGesture(doc, scope, task);
    setError('');
  }
  function attempt(task: () => void) {
    try { task(); } catch (error) { setError((error as Error).message); }
  }
  function switchSection(next: Surface, id?: string, restore?: HTMLElement) {
    if (next === 'details' && surface !== 'details') {
      const active = document.activeElement;
      detailsOpener.current = {
        surface,
        element: active instanceof HTMLElement && (sections.current[surface]?.contains(active) || active.closest('.schedule-mobile')) ? active : undefined,
      };
    }
    focusRequested.current = true;
    setSection({ surface: next, id, restore });
  }
  const choose = (dayId?: string, stripId?: string) => {
    updatePane({ scheduleId: board?.id, dayId, stripId });
    switchSection('details');
  };
  const again = (id: string, destination: 'board' | 'tray') => switchSection(destination, id);
  function change(writes: readonly RegisterWrite[], scope = board?.id) {
    if (scope) run(scope, origin => editSchedule(doc!, scheduleReplica(), writes, origin));
  }
  function move(ids: string[], day: string | null, before?: string) {
    if (!board) return;
    run(board.id, origin => moveScheduleStrips(doc!, scheduleReplica(), board, ids, day, before, origin));
    const target = liveDays.find(row => row.id === day)?.label ?? 'Unscheduled tray';
    setMessage(`${ids.length} ${ids.length === 1 ? 'strip' : 'strips'} moved to ${target}${before ? ', before ' + scheduleStripName(board.strips.find(row => row.id === before)!) : ''}.`);
    again(ids[0], day ? 'board' : 'tray');
  }
  function moveDay(id: string, before?: string) {
    if (!board) return;
    run(board.id, origin => moveShootDay(doc!, scheduleReplica(), board, id, before, origin));
    setMessage('Shoot day moved.');
    again(id, 'board');
  }
  const chosen = board?.strips.filter(row => checked.has(row.id)).map(row => row.id) ?? [];
  const commandStripIds = chosen.length ? chosen : activeStrip ? [activeStrip.id] : [];
  useScheduleActions(pane?.tab.id, {
    newDay: editable && board ? () => setDialog({ kind: 'day' }) : undefined,
    moveStrip: editable && commandStripIds.length ? () => setDialog({ kind: 'move', ids: commandStripIds }) : undefined,
    review: editable && commandStripIds.length ? () => setDialog({ kind: 'review', ids: commandStripIds }) : undefined,
  });

  function drop(event: DragEvent, dayId: string | null, beforeId?: string) {
    if (!drag || !board || !editableNow()) return;
    event.preventDefault();
    event.stopPropagation();
    attempt(() => {
      if ('stripIds' in drag) move(drag.stripIds, dayId, beforeId);
      else if (dayId) {
        let id = '';
        run(board.id, origin => { id = addScheduleScene(doc!, scheduleReplica(), board, drag.scene, dayId, null, origin, beforeId); });
        setMessage('Scene scheduled in ' + liveDays.find(day => day.id === dayId)?.label + '.');
        again(id, 'board');
      }
    });
    setDrag(null);
    setOver(null);
  }
  const dragStart = (event: DragEvent, data: Drag) => {
    if (!editableNow()) { event.preventDefault(); return; }
    event.dataTransfer.setData('text/plain', 'schedule strip');
    event.dataTransfer.effectAllowed = 'move';
    setDrag(data);
  };
  const dragEnd = () => { setDrag(null); setOver(null); };
  const dragOver = (event: DragEvent, id: string) => {
    if (!drag || !editable) return;
    event.preventDefault();
    event.stopPropagation();
    setOver(id);
  };
  const bind = (id: string) => (node: HTMLButtonElement | null) => {
    if (node) focused.current.set(id, node);
    else focused.current.delete(id);
  };

  function stripRow(strip: ScheduleStrip, siblings: ScheduleStrip[] = []) {
    const index = siblings.indexOf(strip);
    const display = scheduleStripName(strip);
    const order = checked.has(strip.id) ? chosen : [strip.id];
    return <li key={strip.id} className={over === strip.id ? 'schedule-insert' : undefined}
      draggable={editable && !!strip.placement && strip.status !== 'deleted'}
      onDragStart={event => dragStart(event, { stripIds: order })} onDragEnd={dragEnd}
      onDragOver={event => dragOver(event, strip.id)} onDrop={event => drop(event, strip.placement?.parentId ?? null, strip.id)}>
      <div className="schedule-strip">
        {editable && strip.status !== 'deleted' && strip.status !== 'incomplete' && <label className="schedule-check"><input type="checkbox" aria-label={label('Select ' + display)}
          checked={checked.has(strip.id)} onChange={event => {
            const next = new Set(checked);
            if (event.target.checked) next.add(strip.id); else next.delete(strip.id);
            setChecked(next);
          }} /></label>}
        <button ref={bind(strip.id)} className="schedule-select" onClick={() => choose(strip.placement?.parentId ?? undefined, strip.id)}>
          <strong>{display}</strong>
          <span>{[strip.scene?.script, strip.scene?.scene.intExt, strip.scene?.scene.time,
            strip.kind === 'scene' ? schedulePages(strip.eighths) : '', strip.override !== null ? 'Estimate' : '',
            strip.status !== 'active' ? strip.status : '', ...strip.changes, strip.allocationExceeded ? allocationWarning : ''].filter(Boolean).join(' · ')}</span>
          {!!strip.scene?.cast.length && <>
            <span aria-hidden="true">{strip.scene.cast.map(member => member.name.split(/\s+/).map(part => part[0]).join('')).join(' · ')}</span>
            <span className="sr-only">{strip.scene.cast.map(member => member.name).join(', ')}</span>
          </>}
        </button>
        {editable && strip.status !== 'deleted' && strip.status !== 'incomplete' && <div className="schedule-actions">
          <button className="btn" onClick={() => setDialog({ kind: 'move', ids: order })}>Move to day…</button>
          {index > 0 && <button className="btn" aria-label={label('Move before previous strip: ' + display)} onClick={() => attempt(() => move([strip.id], strip.placement?.parentId ?? null, siblings[index - 1].id))}>Move before</button>}
          {index >= 0 && index < siblings.length - 1 && <button className="btn" aria-label={label('Move after next strip: ' + display)} onClick={() => attempt(() => move([strip.id], strip.placement?.parentId ?? null, siblings[index + 2]?.id))}>Move after</button>}
          {strip.placement?.parentId && <button className="btn" onClick={() => attempt(() => move([strip.id], null))}>{strip.status === 'orphan' ? 'Move to Recovery' : 'Return to unscheduled'}</button>}
        </div>}
      </div>
    </li>;
  }

  function note(id: string, body: string, name: string) {
    if (!doc) return null;
    const key = scheduleNoteRoot(id);
    let text = plainProductionText(doc, key);
    if (!text && doc.share.has(key)) return <p role="status">This note contains invalid data.</p>;
    if (!text && editable) text = doc.getText(key);
    return <label className="field">{name}
      {text ? <CollaborativeTextInput text={text} label={label(name)} max={productionLimits.localNote} editable={editableNow} readOnly={!editable} history={board && history(doc, board.id)} /> : <span>{body || 'No notes'}</span>}
      {body.length > productionLimits.localNote && <span role="status">Merged notes exceed 20,000 characters. They remain available for export.</span>}
    </label>;
  }

  const missingSources = board && [...board.docs.keys()].some(id => scripts.some(script => script.id === id) && !projectSources.get(id)?.script);
  const viewStatus = !board?.docs.size ? 'Choose scripts to see unscheduled scenes.' :
    missingSources ? 'Some scripts are still loading or unavailable offline.' :
      !board.available.length ? 'The selected scripts contain no scenes.' :
      board.available.every(row => row.snapshot.omitted) ? 'All scenes are inactive.' : 'All active scenes are scheduled.';
  const matchesFilters = (scene: ScheduleScene) => {
    const match = (query: string, value: string) => value.toLowerCase().includes(query.trim().toLowerCase());
    return (!filters.script || filters.script === scene.ref.docId) &&
      match(filters.intExt, scene.scene.intExt) && match(filters.location, scene.scene.location) &&
      match(filters.time, scene.scene.time) && match(filters.cast, scene.cast.map(member => member.name).join(' '));
  };
  const tray = board?.unscheduled.filter(matchesFilters) ?? [];
  const inTray = board?.strips.filter(row => row.status === 'unscheduled' &&
    (row.scene ? matchesFilters(row.scene) : !Object.values(filters).some(value => value.trim()))) ?? [];
  const onBoard = new Set(liveDays.flatMap(day => day.strips.map(strip => strip.id)));
  const presentInRecovery = (map: 'scDays' | 'scStrips', id: string, notes: string) =>
    !!notes || projection?.registers.get(map)?.get(id)?.has('exists');
  const recovery = board?.strips.filter(row => !['active', 'unscheduled'].includes(row.status) && !onBoard.has(row.id) &&
    (row.status !== 'incomplete' || presentInRecovery('scStrips', row.id, row.notes))) ?? [];
  const removedDays = board?.days.filter(day => !day.live && presentInRecovery('scDays', day.id, day.notes)) ?? [];
  const selectedHistory = activeStrip && projection?.registers.get('scStrips')?.get(activeStrip.id)?.get('placement');
  const downloads = board && projectId ? '/api/projects/' + encodeURIComponent(projectId) + '/schedule/' + encodeURIComponent(board.id) + '/' : '';
  const [exportNotes, setExportNotes] = useState(false);
  const [appendix, setAppendix] = useState(false);

  return <section className="schedule-view" aria-label={label('Shooting Schedule')} tabIndex={-1} ref={root}
    onKeyDown={event => { if (event.key === 'Escape' && drag) dragEnd(); }}>
    {scripts.map(script => <ScheduleScript key={script.id} id={script.id} name={script.name} onSource={setSource} />)}
    <RecoveredProductionText entries={projection?.recoveryText} />
    <header className="schedule-header">
      <h1>Shooting Schedule</h1>
      <div className="schedule-actions">
        {!!boards.length && <label className="field">Schedule<select aria-label={label('Schedule')} value={board?.id ?? ''} onChange={event => {
          updatePane({ scheduleId: event.target.value, dayId: undefined, stripId: undefined });
          switchSection('board');
        }}>
          {!board && <option value="">Choose a schedule</option>}
          {boards.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>}
        {editable && <button className="btn primary" onClick={() => setDialog({ kind: 'schedule' })}>New schedule</button>}
        {board && editable && <>
          <button className="btn" onClick={() => setDialog({ kind: 'scripts', selected: new Set(board.docs.keys()) })}>Choose scripts</button>
          <button className="btn" onClick={() => setDialog({ kind: 'day' })}>Add shoot day</button>
          <button className="btn" onClick={() => openModal({ kind: 'share.links', payload: { resource: {
            kind: 'schedule', resourceId: board.id, title: board.name,
            disclosure: shareDisclosure(scheduleShareFields, false) + ' Private notes and directory details stay in the project.',
          } } })}>Manage share links</button>
        </>}
        {board && <button className="btn" onClick={() => setDialog({ kind: 'export' })}>Preview exports</button>}
        {board && editable && <>
          <button className="btn" onClick={() => { if (editableNow()) { history(doc!, board.id).undo(); setMessage(''); } }}>Undo schedule edit</button>
          <button className="btn" onClick={() => { if (editableNow()) { history(doc!, board.id).redo(); setMessage(''); } }}>Redo schedule edit</button>
        </>}
      </div>
    </header>
    <div role="status" aria-live="polite">{message}</div>
    {error && <p role="alert" className="error">{error}</p>}
    {conn?.state === 'offline' && <p className="muted">Offline. Changes sync when connected.</p>}
    {conn?.state === 'denied' && <p role="alert">You no longer have access to this project.</p>}
    {!conn && <p className="muted" role="status">Loading schedule…</p>}
    {!!projection?.invalid && <p role="status">Some schedule records need repair.</p>}
    {conn && !board && <p className="empty">{scripts.length ? 'Choose or create a schedule.' : 'This project has no scripts.'}</p>}
    {board && <div className="schedule-content" data-surface={surface}>
      <nav className="schedule-mobile schedule-actions" aria-label={label('Schedule sections')}>
        <button className="btn" aria-pressed={surface === 'board'} onClick={() => switchSection('board')}>Stripboard</button>
        <button className="btn" aria-pressed={surface === 'tray'} onClick={() => switchSection('tray')}>Unscheduled</button>
        {(activeDay || activeStrip) && <button className="btn" aria-pressed={surface === 'details'} onClick={() => switchSection('details')}>Details</button>}
      </nav>
      <section className="schedule-tray" ref={node => { sections.current.tray = node; }} tabIndex={-1} aria-label={label('Unscheduled scenes')} onDragOver={event => dragOver(event, 'tray')} onDrop={event => drop(event, null)}>
        <h2>Unscheduled</h2>
        <details>
          <summary>Filter scenes</summary>
          <label className="field">Script<select value={filters.script} onChange={event => setFilters({ ...filters, script: event.target.value })}>
            <option value="">All scripts</option>
            {scripts.filter(script => board.docs.has(script.id)).map(script => <option value={script.id} key={script.id}>{script.name}</option>)}
          </select></label>
          {(['intExt', 'location', 'time', 'cast'] as const).map((filter, i) => <label key={filter} className="field">{['INT/EXT', 'Location', 'Story time', 'Cast'][i]}
            <input value={filters[filter]} onChange={event => setFilters({ ...filters, [filter]: event.target.value })} />
          </label>)}
        </details>
        {inTray.length > 0 && <ol className="schedule-list">{inTray.slice(0, limit).map(row => stripRow(row, inTray))}</ol>}
        {!tray.length && !inTray.length && <p className="muted">{(board.unscheduled.length || board.strips.some(row => row.status === 'unscheduled')) ? 'No scenes match these filters.' : viewStatus}</p>}
        <ol className="schedule-list">{tray.slice(0, limit).map(row => <li key={sceneRefKey(row.ref)} className="schedule-strip"
          draggable={editable} onDragStart={event => dragStart(event, { scene: row })} onDragEnd={dragEnd}>
          <div><strong>{row.snapshot.number} · {row.snapshot.heading}</strong>
            <div className="muted">{[row.script, row.scene.intExt, row.scene.time, schedulePages(row.eighths)].filter(Boolean).join(' · ')}</div>
          </div>
          {editable && <button className="btn" aria-disabled={!liveDays.length} aria-label={label('Schedule scene ' + row.snapshot.number + ' ' + row.snapshot.heading)}
            onClick={() => { if (liveDays.length) setDialog({ kind: 'scene', scene: row }); }}>Schedule scene</button>}
        </li>)}</ol>
        {(tray.length > limit || inTray.length > limit) && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more scenes</button>}
      </section>
      <section className="schedule-board" ref={node => { sections.current.board = node; }} tabIndex={-1} aria-label={label('Stripboard')}>
        <h2>Stripboard</h2>
        {chosen.length > 0 && editable && <div className="schedule-actions">
          <button className="btn" onClick={() => setDialog({ kind: 'move', ids: chosen })}>Move selected ({chosen.length})</button>
          <button className="btn" onClick={() => setDialog({ kind: 'review', ids: chosen })}>Review selected</button>
          <button className="btn" onClick={() => setChecked(new Set())}>Clear selection</button>
        </div>}
        {!liveDays.length && <p className="muted">No shoot days yet.</p>}
        {liveDays.slice(0, limit).map((day, index) => {
          const facts = scheduleDayFacts(day);
          return <section key={day.id} className={'schedule-day' + (over === day.id ? ' schedule-insert' : '')}
          aria-label={label(day.label + ' ' + index)} onDragOver={event => dragOver(event, day.id)} onDrop={event => drop(event, day.id)}>
          <header>
            <h3><button className="schedule-select" ref={bind(day.id)} onClick={() => choose(day.id)}>{day.label}</button></h3>
            <p className="muted">{[scheduleDate(day), day.unit, day.timezone].filter(Boolean).join(' · ')}</p>
            <p>{facts.summary}</p>
            {facts.call && <p>{facts.call}</p>}
            {facts.warnings.map(warning => <p role="status" key={warning}>{warning}</p>)}
            {!!day.totals.cast.length && <details><summary>Cast and contributing scenes</summary>
              <ul>{day.totals.cast.map(member => <li key={member.key}>
                {member.name}{!member.characterId && ' (unresolved character)'} · {member.stripIds.map(id => scheduleStripName(day.strips.find(strip => strip.id === id)!)).join(', ')}
              </li>)}</ul>
            </details>}
            {editable && <div className="schedule-actions">
              <button className="btn" onClick={() => setDialog({
                kind: 'day',
                day,
                seenFields: snapshotFields(projection?.registers.get('scDays')?.get(day.id), ['label', 'timezone', 'date', 'unit', 'generalCall', 'primaryLocationId']),
              })}>Edit day</button>
              <button className="btn" onClick={() => setDialog({ kind: 'banner', day })}>Add banner</button>
              {conn?.provider.isSynced && day.strips.length > 1 && <button className="btn" onClick={() => setDialog({
                kind: 'reorder', day, preview: currentDayOrder(doc!, board.id, day.id),
              })}>Re-space strips…</button>}
              {index > 0 && <button className="btn" onClick={() => attempt(() => moveDay(day.id, liveDays[index - 1].id))}>Day earlier</button>}
              {index < liveDays.length - 1 && <button className="btn" onClick={() => attempt(() => moveDay(day.id, liveDays[index + 2]?.id))}>Day later</button>}
            </div>}
          </header>
          <ol className="schedule-list">{day.strips.slice(0, limit).map(row => stripRow(row, day.strips))}</ol>
          {day.strips.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more strips</button>}
          </section>;
        })}
        {liveDays.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more days</button>}
        {(recovery.length > 0 || removedDays.length > 0) && <section>
          <h3>Recovery</h3>
          {removedDays.map(day => <button key={day.id} className="btn" ref={bind(day.id)} onClick={() => choose(day.id)}>Removed day · {day.label}</button>)}
          <p className="muted">Resolve duplicate placements and recover strips from removed days.</p>
          <ol className="schedule-list">{recovery.slice(0, limit).map(row => stripRow(row))}</ol>
        </section>}
        <details>
          <summary>Day summary</summary>
          <p>Distinct script pages · {schedulePages(board.distinctPages.unavailable ? null : board.distinctPages.eighths)}</p>
          <div className="schedule-summary"><table className="grid">
            <thead><tr><th scope="col">Day</th><th scope="col">Date</th><th scope="col">Unit</th><th scope="col">Scheduled workload</th></tr></thead>
            <tbody>{liveDays.map(day => <tr key={day.id}>
              <th scope="row">{day.label}</th><td>{scheduleDate(day)}</td><td>{day.unit}</td><td>{daySummary(day)}</td>
            </tr>)}</tbody>
          </table></div>
        </details>
        <FieldHistory fields={projection?.registers.get('scSchedules')?.get(board.id)} receipt={receipt.current} resolve={editable ? (field, value) => attempt(() => change([['scSchedules', board.id, field, value]])) : undefined} />
      </section>
      {(activeDay || activeStrip) && <aside className="schedule-details" ref={node => { sections.current.details = node; }} tabIndex={-1} aria-label={label('Schedule details')}>
        <h2 tabIndex={-1}>Details</h2>
        <button className="btn schedule-mobile" onClick={() => switchSection(detailsOpener.current.surface, undefined, detailsOpener.current.element)}>Back</button>
        {activeDay && !activeStrip && <>
          <h3>{activeDay.label}</h3>
          {editable && activeDay.live && <ActionHost slot="schedule.day-actions" docId={activeDay.id} context={activeDay} />}
          {note(activeDay.id, activeDay.notes, 'Day notes')}
          <FieldHistory fields={projection?.registers.get('scDays')?.get(activeDay.id)} receipt={receipt.current} orderSummary={formatOrdinalPosition(liveDays.findIndex(day => day.id === activeDay.id), liveDays.length)} resolve={editable ? (field, value) => attempt(() => {
            if (field === 'timezone' && (typeof value !== 'string' || !isTimeZone(value))) throw new Error('Enter a valid IANA timezone.');
            if (field === 'date' || field === 'timezone' || field === 'generalCall') {
              validateDayCall({
                date: field === 'date' ? (value as string | null) : activeDay.date,
                timezone: field === 'timezone' ? (value as string) : activeDay.timezone,
                generalCall: field === 'generalCall' ? (value as LocalTime | null) : activeDay.generalCall,
              });
            }
            change([['scDays', activeDay.id, field, value]]);
          }) : undefined} />
          {activeDay.location && <button className="btn" onClick={() => openView({ kind: 'entity', payload: { ref: 'location:' + canonicalName(activeDay.location!.name) } })}>Open location · {activeDay.location.name}</button>}
          {editable && <button className="btn" onClick={() => attempt(() => {
            change([['scDays', activeDay.id, 'exists', !activeDay.live]]);
            setMessage(activeDay.live ? 'Day removed. Its strips are in Recovery.' : 'Day restored.');
          })}>{activeDay.live ? 'Remove day' : 'Restore day'}</button>}
        </>}
        {activeStrip && <>
          <h3>{scheduleStripName(activeStrip)}</h3>
          <p>{activeStrip.status}{activeStrip.changes.length ? ' · ' + activeStrip.changes.join(', ') : ''}</p>
          {note(activeStrip.id, activeStrip.notes, 'Strip notes')}
          {activeStrip.kind === 'scene' && <dl>
            <dt>Reviewed scene</dt><dd>{activeStrip.review ? activeStrip.review.number + ' · ' + activeStrip.review.heading : 'No baseline'}</dd>
            <dt>Current scene</dt><dd>{activeStrip.scene ? activeStrip.scene.snapshot.number + ' · ' + activeStrip.scene.snapshot.heading : activeStrip.status}</dd>
          </dl>}
          {editable && <div className="schedule-actions">
            {activeStrip.scene && activeStrip.status !== 'deleted' && <button className="btn" onClick={() => setDialog({ kind: 'review', ids: [activeStrip.id] })}>Review scene changes</button>}
            {activeStrip.kind === 'scene' && activeStrip.status !== 'deleted' && <button className="btn" onClick={() => setDialog({ kind: 'reassign', strip: activeStrip })}>Reassign scene…</button>}
            {activeStrip.scene && !activeStrip.scene.snapshot.omitted && <button className="btn" onClick={() => setDialog({ kind: 'scene', scene: activeStrip.scene!, segment: true })}>Additional shooting segment</button>}
            <button className="btn" onClick={() => setDialog({
              kind: 'allocation',
              strip: activeStrip,
              seenFields: snapshotFields(projection?.registers.get('scStrips')?.get(activeStrip.id), ['segmentLabel', 'pageEighthsOverride', 'estimateMinutes']),
            })}>{activeStrip.status === 'duplicate' ? 'Convert to shooting segment' : 'Edit estimates'}</button>
            <button className="btn" onClick={() => attempt(() => change([['scStrips', activeStrip.id, 'exists', ['deleted', 'incomplete'].includes(activeStrip.status)]]))}>
              {['deleted', 'incomplete'].includes(activeStrip.status) ? 'Restore strip' : 'Remove strip'}
            </button>
          </div>}
          <FieldHistory fields={projection?.registers.get('scStrips')?.get(activeStrip.id)} receipt={receipt.current} omitPlacement resolve={editable ? (field, value) => attempt(() => {
            if (field === 'segmentLabel' || field === 'pageEighthsOverride') {
              const nextSegment = field === 'segmentLabel' ? String(value ?? '').trim() : activeStrip.segmentLabel.trim();
              const nextOverride = field === 'pageEighthsOverride' ? (value as number | null) : activeStrip.override;
              if (nextSegment && nextOverride === null) throw new Error('A shooting segment needs an explicit page allocation.');
            }
            change([['scStrips', activeStrip.id, field, value]]);
          }) : undefined} />
          {selectedHistory && <details>
            <summary>Placement history</summary>
            <ol>{selectedHistory.map((version, index) => {
              const parent = (version.v as { parentId: string | null }).parentId;
              return <li key={version.operationId}>
                {index === 0 ? 'Current' : 'Earlier'} · {parent ? board.days.find(day => day.id === parent)?.label ?? 'Unavailable day' : 'Unscheduled tray'}
                <div>Writer {version.writer} · Logical time {version.t}</div>
                <div>Seen on this device {receipt.current.get(version.operationId) ?? 'just now'}</div>
              </li>;
            })}</ol>
          </details>}
        </>}
      </aside>}
    </div>}
    {canEdit && dialog?.kind === 'schedule' && <ScheduleForm title="New schedule" dismiss={() => setDialog(null)} submit="Create schedule" save={form => {
      const id = crypto.randomUUID();
      run(id, origin => { createSchedule(doc!, scheduleReplica(), formText(form, 'name').trim(), form.getAll('script').map(String), origin, id); });
      updatePane({ scheduleId: id, dayId: undefined, stripId: undefined });
      switchSection('board');
    }}>
      {textField('Schedule name', 'name', 120, '', true)}
      <fieldset><legend>Scripts</legend>{scripts.map(script => <label key={script.id}><input type="checkbox" name="script" value={script.id} />{script.name}</label>)}</fieldset>
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'scripts' && <ScheduleForm title="Choose scripts" dismiss={() => setDialog(null)} save={form => {
      const selected = new Set(form.getAll('script').map(String));
      const wanted = new Set(board.docs.keys());
      for (const script of scripts) {
        const checked = selected.has(script.id);
        if (checked === dialog.selected.has(script.id)) continue;
        if (checked) wanted.add(script.id);
        else wanted.delete(script.id);
      }
      run(board.id, origin => setScheduleScripts(doc!, scheduleReplica(), board.id, [...wanted], origin));
    }}>
      <fieldset><legend>Scripts</legend>{scripts.map(script => <label key={script.id}><input type="checkbox" name="script" value={script.id} defaultChecked={dialog.selected.has(script.id)} />{script.name}</label>)}</fieldset>
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'day' && <ScheduleForm title={dialog.day ? 'Edit shoot day' : 'Add shoot day'} dismiss={() => setDialog(null)} save={form => {
      const values = dayValues(form);
      if (!isTimeZone(values.timezone)) throw new Error('Enter a valid IANA timezone.');
      const id = dialog.day?.id;
      if (id && dialog.day) {
        const day = dialog.day;
        const liveDay = board.days.find(row => row.id === id);
        if (!liveDay) throw new Error('This shoot day is no longer available.');
        if (values.date !== day.date || values.timezone !== day.timezone ||
          JSON.stringify(values.generalCall) !== JSON.stringify(day.generalCall)) validateDayCall(values);
        const prior = { label: day.label.trim(), timezone: day.timezone, date: day.date, unit: day.unit.trim(), generalCall: day.generalCall, primaryLocationId: day.primaryLocationId };
        const dayFields = readScheduleRegisters(doc!).maps.get('scDays')?.get(id);
        const skipped: string[] = [];
        const writes = Object.entries(values).flatMap(([field, value]) => {
          if (JSON.stringify(value) !== JSON.stringify(prior[field as keyof typeof prior])) return [['scDays', id, field, value] as const];
          const seen = dialog.seenFields?.get(field);
          const liveVersions = dayFields?.get(field);
          const liveVersion = fieldOpsVersion(liveVersions);
          if (seen?.conflicted && registerHasConflict(liveVersions) && liveVersion === seen.version) return [['scDays', id, field, value] as const];
          if (seen?.conflicted && liveVersion !== seen.version) skipped.push(humanFieldLabel(field));
          return [];
        });
        if (writes.length) change(writes);
        if (skipped.length) setMessage('Changed elsewhere and kept as updated: ' + skipped.join(', ') + '.');
      }
      else {
        validateDayCall(values);
        run(board.id, origin => createShootDay(doc!, scheduleReplica(), board.id, values.label, values.timezone, origin, values));
      }
    }}><DayFields day={dialog.day} locations={locationChoices} /></ScheduleForm>}
    {canEdit && board && dialog?.kind === 'move' && <ScheduleForm title="Move strips" submit="Move" dismiss={() => setDialog(null)} save={form => {
      move(dialog.ids, formText(form, 'day') || null);
    }}><DayChoice board={board} tray /></ScheduleForm>}
    {canEdit && board && dialog?.kind === 'scene' && <ScheduleForm title={dialog.segment ? 'Additional shooting segment' : 'Schedule scene'} dismiss={() => setDialog(null)} save={form => {
      const scene = dialog.scene;
      let id = '';
      const day = formText(form, 'day');
      run(board.id, origin => {
        id = addScheduleScene(doc!, scheduleReplica(), board, scene, day, dialog.segment ? {
          label: formText(form, 'segment').trim(), eighths: Number(formText(form, 'eighths')),
        } : null, origin);
      });
      setMessage('Scene scheduled in ' + liveDays.find(row => row.id === day)?.label + '.');
      again(id, 'board');
    }}>
      <p>{dialog.scene.snapshot.number} · {dialog.scene.snapshot.heading}</p>
      <DayChoice board={board} day={activeDay?.id} />
      {dialog.segment && <>{textField('Segment label', 'segment', 120, '', true)}
        <label className="field">Allocated page eighths<input name="eighths" type="number" min="0" max="1000000" step="1" required /></label></>}
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'banner' && <ScheduleForm title="Add banner" dismiss={() => setDialog(null)} save={form => {
      run(board.id, origin => addScheduleBanner(doc!, scheduleReplica(), board, dialog.day.id, formText(form, 'kind') as BannerKind, formText(form, 'name').trim(), origin));
    }}>
      <label className="field">Banner type<select name="kind"><option value="meal">Meal</option><option value="move">Company move</option><option value="other">Other</option></select></label>
      {textField('Banner label', 'name', 2000)}
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'review' && <ScheduleForm title="Review scene changes" submit="Mark reviewed" dismiss={() => setDialog(null)} save={() => {
      run(board.id, origin => reviewScheduleStrips(doc!, scheduleReplica(), board, dialog.ids, origin));
      setMessage('Reviewed the selected scenes.');
    }}>
      <ul>{board.strips.filter(row => dialog.ids.includes(row.id)).map(row => <li key={row.id}>
        {scheduleStripName(row)} · {row.changes.join(', ') || 'Current'}
        {row.review && <div>Saved · {row.review.number} · {row.review.heading}</div>}
      </li>)}</ul>
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'reassign' && <ScheduleForm title="Reassign scene" submit="Reassign" dismiss={() => setDialog(null)} save={form => {
      const row = board.available.find(row => sceneRefKey(row.ref) === formText(form, 'reference'));
      if (!row) throw new Error('Choose a scene.');
      change([['scStrips', dialog.strip.id, 'sceneRef', row.ref], ['scStrips', dialog.strip.id, 'review', row.snapshot]]);
    }}>
      <label className="field">Scene<select name="reference" required defaultValue="">
        <option value="">Choose a scene</option>{board.available.map(row => <option key={sceneRefKey(row.ref)} value={sceneRefKey(row.ref)}>
          {row.script} · {row.snapshot.number} · {row.snapshot.heading}
        </option>)}
      </select></label>
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'reorder' && <ScheduleForm title="Re-space strip positions" submit="Re-space" dismiss={() => setDialog(null)} save={() => {
      if (!conn?.provider.isSynced) throw new Error('Reconnect before re-spacing this day.');
      run(board.id, origin => respaceShootDay(doc!, scheduleReplica(), board.id, dialog.day.id, dialog.preview, origin));
      setMessage('Strip positions refreshed.');
    }}>
      <p>This gives the strips in {dialog.day.label} new placement ranks in the order below. If someone moves a strip before you save, open a fresh preview.</p>
      <ol>{dialog.preview.map(row => {
        const strip = board.strips.find(strip => strip.id === row.id);
        return <li key={row.id}>{strip ? scheduleStripName(strip) : 'Incomplete strip'}</li>;
      })}</ol>
    </ScheduleForm>}
    {canEdit && board && dialog?.kind === 'allocation' && <ScheduleForm title="Strip estimates" dismiss={() => setDialog(null)} save={form => {
      const page = formText(form, 'eighths'), minutes = formText(form, 'minutes'), segment = formText(form, 'segment').trim();
      const strip = dialog.strip;
      const writes: RegisterWrite[] = [];
      const eighths = page ? Number(page) : null;
      const current = board.strips.find(row => row.id === strip.id);
      if (!current) throw new Error('This strip is no longer available.');
      const stripFields = readScheduleRegisters(doc!).maps.get('scStrips')?.get(strip.id);
      const skipped: string[] = [];
      const shouldWrite = (field: string, touched: boolean) => {
        if (touched) return true;
        const seen = dialog.seenFields?.get(field);
        const liveVersions = stripFields?.get(field);
        const liveVersion = fieldOpsVersion(liveVersions);
        if (seen?.conflicted && registerHasConflict(liveVersions) && liveVersion === seen.version) return true;
        if (seen?.conflicted && liveVersion !== seen.version) skipped.push(humanFieldLabel(field));
        return false;
      };
      const changedSegment = form.has('segment') && shouldWrite('segmentLabel', segment !== strip.segmentLabel.trim());
      const changedPages = form.has('eighths') && shouldWrite('pageEighthsOverride', eighths !== strip.override);
      if ((changedSegment || changedPages) && (changedSegment ? segment : current.segmentLabel) &&
        (changedPages ? eighths : current.override) === null) throw new Error('A shooting segment needs an explicit page allocation.');
      if (changedSegment) writes.push(['scStrips', strip.id, 'segmentLabel', segment]);
      if (changedPages) writes.push(['scStrips', strip.id, 'pageEighthsOverride', eighths]);
      const duration = minutes ? Number(minutes) : null;
      if (shouldWrite('estimateMinutes', duration !== strip.minutes)) writes.push(['scStrips', strip.id, 'estimateMinutes', duration]);
      if (writes.length) change(writes);
      if (skipped.length) setMessage('Changed elsewhere and kept as updated: ' + skipped.join(', ') + '.');
    }}>
      {dialog.strip.kind === 'scene' && <>
        {textField('Segment label', 'segment', 120, dialog.strip.segmentLabel, dialog.strip.status === 'duplicate')}
        <label className="field">Allocated page eighths<input name="eighths" type="number" min="0" max="1000000" step="1" defaultValue={dialog.strip.override ?? ''} /></label>
      </>}
      <label className="field">Estimated minutes<input name="minutes" type="number" min="0" max="1000000" step="1" defaultValue={dialog.strip.minutes ?? ''} /></label>
    </ScheduleForm>}
    {board && dialog?.kind === 'export' && <ScheduleModal title="Schedule exports" dismiss={() => setDialog(null)}><div className="modal-body">
      <p>{board.name}</p>
      <ul>{liveDays.map(day => <li key={day.id}>{day.label} · {daySummary(day)}</li>)}</ul>
      <p className="muted">Exports use the latest synced schedule.</p>
      <div className="schedule-form">
        <label htmlFor={unique + 'notes'}><input id={unique + 'notes'} type="checkbox" checked={exportNotes} onChange={event => setExportNotes(event.target.checked)} />Include private notes</label>
        <label htmlFor={unique + 'appendix'}><input id={unique + 'appendix'} type="checkbox" checked={appendix} onChange={event => setAppendix(event.target.checked)} />Include inactive and recovery appendix in PDF</label>
        <div className="schedule-actions">
          <a className="btn" href={downloads + 'pdf?notes=' + exportNotes + '&inactive=' + appendix}>Download PDF</a>
          <a className="btn" href={downloads + 'csv?notes=' + exportNotes}>Download CSV</a>
          <a className="btn" href={downloads + 'summary.csv?notes=' + exportNotes}>Download day summary CSV</a>
        </div>
      </div>
    </div></ScheduleModal>}
  </section>;
}
