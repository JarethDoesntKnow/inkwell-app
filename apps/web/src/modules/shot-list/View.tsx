import { RecoveredProductionText } from '../../kernel/ui/RecoveredProductionText.js';
import { useImageRetry } from '../../kernel/ui/useImageRetry.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { sourceReady } from '../../kernel/sync/index.js';
import { productionLimits, shareDisclosure } from '@inkwell/shared/kernel';
import { shotShareFields } from '@inkwell/shared/modules/shot-list';
import { TextSelection } from 'prosemirror-state';
import { GripVertical } from 'lucide-react';
import { linePosById } from '../../kernel/editor/lines.js';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { collectShots, restoreShots, equipment, reorderPositions, presets, productionText, reviewShot, shotsCsv, summarizeShots, writeFields,
  type Shot, type Scalar } from '@inkwell/shared/modules/shot-list';
import type { ViewContext } from '../../core/modules/api.js';
import { openModal } from '../../core/modules/navigation.js';
import { ActionHost } from '../../core/modules/hosts.js';
import { download } from '../../lib/api.js';
import { useStore, allLeaves, saveLayout } from '../../lib/store.js';
import { useShotActions } from './actions.js';
import { PaneContext, usePaneLabel } from '../../lib/pane.js';
import { revealLine } from '../../editor/navigation.js';
import { viewsFor } from '../../kernel/editor/registry.js';
import { edit, history } from './history.js';
import { mayEdit, useShots } from './data.js';
import { requestShot } from './selection.js';
import { mediaUrl, useLocalPreview, useUploads } from './media.js';
import { ShotTextInput } from './TextInput.js';
import './shots.css';

const emptyFilters = { query: '', scene: '', size: '', gear: '', needsReview: false };
export type ShotFilters = typeof emptyFilters;
export type ShotViewPayload = { docId: string; shotId?: string; filters?: ShotFilters };

export function ReferenceImage({ src, alt }: { src: string; alt: string }) {
  const { failed, retry, fail } = useImageRetry(src);
  return failed ? <p>Unavailable image{alt ? ' (' + alt + ')' : ''} <button type="button" onClick={retry}>Retry</button></p>
    : <img className="shot-reference" src={src} alt={alt} loading="lazy" onError={() => fail()} />;
}

function UploadPreview({ file }: { file: File }) {
  const url = useLocalPreview(file);
  return url && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
    ? <ReferenceImage src={url} alt="" /> : null;
}

function Draft({ label, value, save, type = 'text', maxLength, min, max, step }: {
  label: string; value: Scalar; save: (value: Scalar) => void; type?: string; maxLength?: number; min?: number; max?: number; step?: number | 'any';
}) {
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  return <label>{label}<input aria-label={label} aria-invalid={invalid || undefined} type={type} min={min} max={max} step={step} maxLength={maxLength}
    value={draft ?? (typeof value === 'boolean' ? '' : value ?? '')} onChange={event => { setDraft(event.target.value); setInvalid(false); }}
    onBlur={event => {
      if (draft !== undefined && event.currentTarget.validity.valid) {
        const next = type === 'number' ? (draft === '' ? null : Number(draft)) : draft;
        if (next !== value) save(next);
      }
      setInvalid(draft !== undefined && !event.currentTarget.validity.valid);
      setDraft(undefined);
    }}
    onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') setDraft(undefined);
    }} />{invalid && <span role="alert">Enter {step === 'any' ? 'a number' : 'a whole number'} from {min} to {max}.</span>}</label>;
}

const labels = ['Camera', 'Support', 'Lighting', 'Other equipment'];

export default function ShotView({ payload, projectId }: ViewContext<ShotViewPayload>) {
  const { docId } = payload;
  const pane = useContext(PaneContext);
  const paneLabel = usePaneLabel();
  const { source, projection, project, script } = useShots(projectId, docId);
  const name = useStore(state => state.projects.find(p => p.id === projectId)?.documents.find(d => d.id === docId)?.name) ?? 'Script';
  const [fallback, setFallback] = useState(payload.shotId);
  const [panelFilters, setPanelFilters] = useState(emptyFilters);
  const filters = pane ? payload.filters ?? emptyFilters : panelFilters;
  const { query, scene, size, gear, needsReview } = filters;
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const inspector = useRef<HTMLElement>(null);
  const addImage = useRef<HTMLInputElement>(null);
  const [focusShot, setFocusShot] = useState<{ id: string }>();
  const inspectorOpener = useRef<HTMLElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [dragging, setDragging] = useState<string>();
  const uploads = useUploads(projectId ?? '', docId, project, setError);
  const shots = projection?.shots ?? [];
  const selected = pane ? payload.shotId : fallback;
  const current = shots.find(shot => shot.id === selected);
  useLayoutEffect(() => {
    if (!focusShot || focusShot.id !== current?.id || !inspector.current) return;
    const detail = inspector.current;
    if ((detail.closest('.shot-list')?.clientWidth ?? Infinity) <= 420) {
      detail.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
    detail.focus({ preventScroll: true });
    setFocusShot(undefined);
  }, [current?.id, focusShot]);
  const editable = mayEdit(project);
  const filtered = (projection?.active ?? []).filter(shot => (!scene || shot.sceneId === scene) && (!size || shot.size === size) &&
    (!gear || shot.equipment.some(value => value.toLowerCase().includes(gear.toLowerCase()))) &&
    (!needsReview || !!shot.flags.length) && (shot.title + '\n' + shot.notes).toLowerCase().includes(query.trim().toLowerCase()));
  const total = summarizeShots(filtered);
  const recovery = projection?.recovery ?? [];

  function updatePane(change: Partial<ShotViewPayload>) {
    if (!pane) return;
    const state = useStore.getState();
    const layout = structuredClone(state.layout);
    const tab = allLeaves(layout).find(leaf => leaf.id === pane.leafId)?.tabs.find(tab => tab.id === pane.tab.id);
    if (!tab) return;
    tab.payload = { ...payload, docId, ...change };
    useStore.setState({ layout });
    saveLayout(state.projectId, layout);
  }

  function select(shotId?: string, opener?: HTMLElement) {
    inspectorOpener.current = opener ?? null;
    setFocusShot(shotId ? { id: shotId } : undefined);
    if (pane) updatePane({ shotId });
    else setFallback(shotId);
  }

  function filter(next: Partial<ShotFilters>) {
    const updated = { ...filters, ...next };
    if (pane) updatePane({ filters: updated });
    else setPanelFilters(updated);
  }

  function run(action: (origin: symbol) => void) {
    if (!project || !mayEdit(project)) return setError('Editing access has changed.');
    setError('');
    try { edit(project.ydoc, docId, action); }
    catch (exception) { setError((exception as Error).message); }
  }
  function field(shot: Shot, key: string, value: Scalar) {
    run(origin => writeFields(project!.ydoc, docId, [['shotFields', shot.id, key, value]], origin));
  }
  function reorder(shot: Shot, target: Shot) {
    if (shot.id === target.id) return;
    if (shot.sceneId !== target.sceneId) {
      if (mayEdit(project) && target.scene && !target.scene.omitted) openModal({
        kind: 'shot-list.anchor', payload: { docId, sceneId: target.sceneId, lineIds: [], shotId: shot.id },
      });
      return;
    }
    const ordered = shots.filter(item => item.sceneId === shot.sceneId && !item.deleted && item.position);
    const from = ordered.indexOf(shot), to = ordered.indexOf(target);
    if (from < 0 || to < 0) return;
    const nonLiveOccupied = new Set(shots.filter(item => item.sceneId === shot.sceneId && (item.deleted || !item.position)).map(item => item.position).filter(Boolean));
    run(origin => {
      const updates = reorderPositions(ordered, from, to, nonLiveOccupied);
      writeFields(project!.ydoc, docId, updates.map(u => ['shotFields', u.id, 'position', u.position] as const), origin);
      setMessage('Shot moved to position ' + (to + 1) + '.');
    });
  }
  async function pdf() {
    setError('');
    const snapshot = filtered;
    try {
      const { shotsPdf } = await import('@inkwell/shared/modules/shot-list');
      const loadFont = async (file: string) => {
        const response = await fetch('/fonts/' + file);
        if (!response.ok) throw new Error('The PDF font could not be loaded. Try again.');
        return new Uint8Array(await response.arrayBuffer());
      };
      const filterNames = [scene ? source?.snapshots.get(scene)?.heading : '', size, gear, query, needsReview ? 'Needs review' : ''].filter(Boolean);
      const bytes = await shotsPdf(snapshot, name, loadFont, { filters: filterNames.join(' / ') || undefined });
      download('shots.pdf', bytes, 'application/pdf');
    } catch (exception) { setError((exception as Error).message); }
  }
  async function exportPackage() {
    setError('');
    try {
      const result = await fetch('/api/docs/' + encodeURIComponent(docId) + '/export/production-package');
      if (!result.ok) {
        const body = await result.json().catch(() => null);
        throw new Error(body?.error || 'Could not export the production package.');
      }
      download(name + '.inkwell-production.zip', await result.blob(), 'application/zip');
    } catch (exception) { setError((exception as Error).message); }
  }
  function duplicate(shot: Shot) {
    if (!project || !script || !mayEdit(project)) return;
    setError('');
    const context = { project: project.ydoc, docId, script: script.script };
    try {
      const snapshot = collectShots(context, false);
      if (!snapshot) return;
      let id: string | undefined;
      edit(project.ydoc, docId, origin => {
        id = restoreShots(context, snapshot, 'merge', {
          onlyShot: shot.id, preserveSourceIds: true, origin,
          scopeTexts: texts => history(project.ydoc, docId).addToScope(texts),
        });
      });
      select(id);
    } catch (exception) { setError((exception as Error).message); }
  }
  function step(shot: Shot, amount: number) {
    const group = shots.filter(other => !other.deleted && other.sceneId === shot.sceneId);
    const target = group[group.indexOf(shot) + amount];
    if (target) reorder(shot, target);
  }
  const openSource = () => useStore.getState().openTab({ kind: 'script', docId });

  const selectReview = (step: number) => {
    const review = [...filtered, ...recovery].filter(shot => !shot.deleted && shot.flags.length);
    if (!review.length) return setMessage('No shots need review.');
    const current = review.findIndex(shot => shot.id === selected);
    const next = current < 0 ? (step > 0 ? 0 : review.length - 1) : (current + step + review.length) % review.length;
    select(review[next].id);
  };
  const csv = () => { setError(''); download('shots.csv', shotsCsv(filtered, name), 'text/csv'); };
  const share = () => openModal({ kind: 'share.links', payload: { resource: {
    kind: 'shot-list', docId, title: 'Shot list for ' + name,
    disclosure: shareDisclosure(shotShareFields, true) + ' Changes to the shot list appear when the link reloads.',
  } } });
  const reveal = async (shot: Shot) => {
    const ids = shot.refs.filter(ref => source?.printable.has(ref.lineId)).map(ref => ref.lineId);
    if (!ids.length) return;
    const view = await revealLine(docId, ids[0], { start: 0, end: Number.MAX_SAFE_INTEGER });
    if (!view || ids.length < 2) return;
    const positions = ids.map(id => linePosById(view.state.doc, id)).filter(pos => pos >= 0);
    if (positions.length < 2) return;
    const first = Math.min(...positions), last = Math.max(...positions);
    const end = last + view.state.doc.nodeAt(last)!.nodeSize - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, first + 1, end)));
  };
  const relink = (shot: Shot) => {
    const view = viewsFor(docId).find(view => view.dom.isConnected && view.dom.getClientRects().length);
    if (view) { setError(''); requestShot(docId, view, shot.id); }
    else setError('Split the script beside the shot list, select new source lines, then choose Relink to selection.');
  };
  const markReviewed = (shot: Shot) => {
    if (source && project) run(origin => reviewShot(project.ydoc, docId, shot, source, origin));
  };
  useShotActions(pane?.tab.id, {
    next: () => selectReview(1), previous: () => selectReview(-1),
    csv: projection && !projection.warnings ? csv : undefined,
    pdf: projection && !projection.warnings ? () => { void pdf(); } : undefined,
    share: editable ? share : undefined,
    reveal: current ? () => reveal(current) : undefined,
    review: current && editable && !current.deleted ? () => markReviewed(current) : undefined,
    relink: current && editable && !current.deleted ? () => relink(current) : undefined,
    duplicate: current && editable && !current.deleted ? () => duplicate(current) : undefined,
    delete: current && editable && !current.deleted ? () => field(current, 'deleted', true) : undefined,
    restore: current && editable && current.deleted ? () => field(current, 'deleted', false) : undefined,
    earlier: current && editable && !current.deleted ? () => step(current, -1) : undefined,
    later: current && editable && !current.deleted ? () => step(current, 1) : undefined,
  });

  if (!source || !projection || !project || !sourceReady(project, true)) {
    const blocked = [script?.state, project?.state].some(state => state === 'denied' || state === 'error');
    return <div className="panel"><div className="view-body"><h1>Shot list</h1>
      <p role="status">{blocked ? 'Source unavailable. Check your project access and reopen the shot list.' : 'Loading shot list and script…'}</p></div></div>;
  }

  function row(shot: Shot) {
    return <tr key={shot.id} onDragOver={event => { if (dragging) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); const item = shots.find(s => s.id === dragging); if (item) reorder(item, shot); setDragging(undefined); }}>
      <th scope="row">{editable && shot.active && <span className="shot-drag" draggable role="img" aria-label="Drag to reorder"
        onDragStart={event => { setDragging(shot.id); event.dataTransfer.setData('text/plain', shot.id); }}
        onDragEnd={() => setDragging(undefined)}><GripVertical size={14} /></span>}
        <button className="btn small mono" ref={element => { if (element) rows.current.set(shot.id, element); else rows.current.delete(shot.id); }} aria-pressed={selected === shot.id} onClick={event => select(shot.id, event.currentTarget)}>{shot.label || 'Shot'} {shot.title || 'Untitled'}</button></th>
      <td>{shot.scene?.heading ?? shot.saved?.heading ?? 'Source unavailable'}</td><td>{shot.size}</td>
      <td className="shot-estimate">{shot.estimatedMinutes ?? 'Unknown'}</td><td>{shot.deleted ? 'Deleted' : !shot.active ? 'Source unavailable' : shot.flags.length ? 'Needs review' : ''}
        {editable && shot.incomplete && !shot.deleted && <div className="row wrap">
          <button className="btn small" onClick={() => relink(shot)}>Relink to selection</button>
          <button className="btn small" onClick={() => {
            field(shot, 'exists', false);
            if (selected === shot.id) select();
            search.current?.focus();
          }}>Dismiss</button>
        </div>}
      </td>
    </tr>;
  }
  const notes = current && productionText(project.ydoc, 'shotNotes', docId, current.id);
  return <div className="panel shot-list">
    <div className="view-header shot-toolbar">
      <h1>Shot list</h1>
      <button className="btn small" onClick={openSource}>Open script</button>
      <button className="btn small" aria-disabled={!!projection.warnings} onClick={() => { if (!projection.warnings) csv(); }}>
        Export CSV ({filtered.length})
      </button>
      <button className="btn small" aria-disabled={!!projection.warnings} onClick={() => { if (!projection.warnings) void exportPackage(); }}>Export package</button>
      <button className="btn small" aria-disabled={!!projection.warnings} onClick={() => { if (!projection.warnings) void pdf(); }}>Export PDF ({filtered.length})</button>
      {editable && <button className="btn small" onClick={share}>Manage share links</button>}
    </div>
    <div className="shot-filters">
      <label>Search <input ref={search} value={query} onChange={event => filter({ query: event.target.value })} /></label>
      <label>Scene <select value={scene} onChange={event => filter({ scene: event.target.value })}><option value="">All scenes</option>
        {source.scenes.map(item => <option value={item.id} key={item.id}>{item.number} {item.heading}</option>)}</select></label>
      <label>Size <select value={size} onChange={event => filter({ size: event.target.value })}><option value="">All sizes</option>
        {presets.size.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Equipment <input value={gear} onChange={event => filter({ gear: event.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={needsReview} onChange={event => filter({ needsReview: event.target.checked })} /> Needs review</label>
    </div>
    <p className="shot-summary" role="status">{filtered.length} {filtered.length === 1 ? 'shot' : 'shots'} · {total.minutes} min · {total.unknown} unestimated
      {editable && <span> · {project.state === 'synced' ? 'Saved' : project.state === 'offline' ? 'Offline' : 'Syncing'}</span>}</p>
    {projection.oversizedText > 0 && <p role="status">Production text is over the limit.</p>}
    <RecoveredProductionText entries={projection.recoveryText} />
    {projection.warnings > 0 && <p role="alert">Some shot data needs repair. Exports are paused until it is repaired.</p>}
    {error && <p role="alert">{error}</p>}
    <span className="sr-only" aria-live="polite">{message}</span>
    <div className="shot-body">
      <section aria-label={paneLabel('Shots')} className="shot-rows">
        {filtered.length ? <table className="grid"><thead><tr><th>Shot</th><th>Scene</th><th>Size</th><th>Minutes</th><th>Status</th></tr></thead>
          <tbody>{filtered.map(row)}</tbody></table> : <p className="muted">{!source.scenes.length
            ? (editable ? 'Add a scene heading in the script to start planning shots.' : 'This script has no scenes yet.')
            : source.scenes.every(scene => scene.omitted || scene.cut)
              ? (editable ? 'Every scene is omitted or cut. Restore a scene in the script to plan its shots.' : 'Every scene in this script is omitted or cut.')
            : projection.active.length ? 'No shots match these filters.'
              : (editable ? 'Select printable lines in the script and choose Create shot from selection.' : 'No shots have been added to this script yet.')}</p>}
        {!filtered.length && !!projection.active.length && <button className="btn small" onClick={() => { filter(emptyFilters); search.current?.focus(); }}>Clear filters</button>}
        {recovery.length > 0 && <><h2>Removed from script</h2>
          <table className="grid"><thead><tr><th>Shot</th><th>Scene</th><th>Size</th><th>Minutes</th><th>Status</th></tr></thead><tbody>{recovery.map(row)}</tbody></table></>}
      </section>
      {current && <section ref={inspector} tabIndex={-1} className="shot-inspector" data-shot-id={current.id} aria-label={paneLabel('Shot inspector')} key={current.id}>
        <div className="row wrap"><h2>{current.label || 'Shot'}</h2><button className="btn small" onClick={() => { (inspectorOpener.current?.isConnected ? inspectorOpener.current : rows.current.get(current.id) ?? search.current)?.focus(); select(); }}>Close inspector</button></div>
        <p className="mono">{current.scene?.heading ?? current.saved?.heading ?? 'Source unavailable'} <small>{current.id.slice(0, 8)}</small></p>
        {current.flags.length > 0 && <p>{current.flags.map(flag => flag.replaceAll('-', ' ')).join(', ')}</p>}
        {current.unresolved && <p>One or more source lines are unavailable. Restore the original lines or relink to a new selection.</p>}
        {current.saved && current.flags.length > 0 && <p>Last reviewed scene {current.saved.number} {current.saved.heading}</p>}
        {!!current.changedLines.length && <dl className="shot-line-changes">
          {current.changedLines.map(line => <div key={line.id}>
            <dt>Last reviewed line</dt><dd>{line.before ?? 'No saved line text'}</dd>
            <dt>Current line</dt><dd>{line.after ?? 'Source unavailable'}</dd>
          </div>)}
        </dl>}
        <div className="row wrap">
          {current.refs.some(ref => source.printable.has(ref.lineId)) && <button className="btn small" onClick={() => reveal(current)}>Go to script</button>}
          {editable && !current.deleted && <>
            <button className="btn small" onClick={() => markReviewed(current)}>Mark reviewed</button>
            <button className="btn small" onClick={() => relink(current)}>Relink to selection</button>
            <button className="btn small" onClick={() => duplicate(current)}>Duplicate shot</button>
            <button className="btn small" onClick={() => step(current, -1)}>Move earlier</button>
            <button className="btn small" onClick={() => step(current, 1)}>Move later</button>
          </>}
          {editable && <button className="btn small" onClick={() => field(current, 'deleted', !current.deleted)}>{current.deleted ? 'Restore shot' : 'Delete shot'}</button>}
          <ActionHost slot="shot-list.inspector-actions" docId={docId} quiet />
        </div>
        {editable && !current.deleted ? <>
          <div className="shot-fields">
            <Draft label="Title" value={current.title} maxLength={120} save={value => field(current, 'title', value)} />
            {Object.entries(presets).map(([key, options]) => <label key={key}>{key[0].toUpperCase() + key.slice(1)}
              <select value={current[key as keyof typeof presets]} onChange={event => field(current, key, event.target.value)}>
                {options.map(value => <option key={value}>{value}</option>)}</select></label>)}
            <Draft label="Lens (mm)" value={current.lensMm} type="number" min={1} max={2000} step="any" save={value => field(current, 'lensMm', value)} />
            <Draft label="Estimated minutes" value={current.estimatedMinutes} type="number" min={0} max={1440} save={value => field(current, 'estimatedMinutes', value)} />
            {equipment.map((key, index) => <Draft key={key} label={labels[index]} value={current.equipment[index]} maxLength={500} save={value => field(current, key, value)} />)}
          </div>
          {notes && <label>Notes<ShotTextInput history={history(project.ydoc, docId)} text={notes} label="Notes" max={productionLimits.localNote} editable={() => mayEdit(project)} /></label>}
          <label>Add reference image <input ref={addImage} type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
            const file = event.target.files?.[0];
            if (file) void uploads.add(current.id, file);
            event.target.value = '';
          }} /></label>
        </> : <><p>{current.title || 'Untitled'}</p>
          <p>{current.size} · {current.angle} · {current.movement} · {current.estimatedMinutes === null ? 'Time unknown' : `${current.estimatedMinutes} min`}</p>
          {current.lensMm !== null && <p>Lens {current.lensMm} mm</p>}
          {current.equipment.filter(Boolean).length > 0 && <p>{current.equipment.filter(Boolean).join(', ')}</p>}
          {current.notes && <p className="shot-notes">{current.notes}</p>}</>}
        {uploads.rows.filter(item => item.shotId === current.id).map(item => <div key={item.id} data-image-row role="status">
          <UploadPreview file={item.file} />
          {item.file.name} · {uploads.pending.has(item.id) ? 'Uploading' : uploads.failures[item.id] || 'Queued'}
          {editable && <button className="btn small" onClick={() => uploads.retry(item)}>Retry</button>}
          <button className="btn small" data-remove-image onClick={event => {
            focusAfterRowRemoval(event.currentTarget, '[data-image-row]', '[data-remove-image]', addImage.current ?? inspector.current);
            uploads.cancel(item.id);
          }}>Cancel upload</button>
        </div>)}
        {current.images.map(image => {
          const alt = productionText(project.ydoc, 'shotImageAlt', docId, image.id);
          return <div key={image.id} data-image-row><ReferenceImage src={mediaUrl(projectId!, image.assetId)} alt={image.alt} />
            {editable && !current.deleted && <>{alt && <label>Image description <ShotTextInput history={history(project.ydoc, docId)} text={alt} label="Image description" max={productionLimits.localAlt} editable={() => mayEdit(project)} /></label>}
              <button className="btn small" data-remove-image onClick={event => {
                focusAfterRowRemoval(event.currentTarget, '[data-image-row]', '[data-remove-image]', addImage.current);
                run(origin => writeFields(project.ydoc, docId, [['shotImageFields', image.id, 'deleted', true]], origin));
              }}>Remove image</button></>}</div>;
        })}
      </section>}
    </div>
  </div>;
}
