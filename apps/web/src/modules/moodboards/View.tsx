import { ImageChoice } from '../../kernel/ui/ImageChoice.js';
import { RecoveredProductionText } from '../../kernel/ui/RecoveredProductionText.js';
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { productionLimits, tupleKey } from '@inkwell/shared/kernel';
import { describeSceneChanges } from '@inkwell/shared/modules/breakdown';
import {
  addMoodCard, addMoodLink, createMoodBoard, moodTargetKey, moveMoodCard, repairMoodOrder, restoreMoodCard, updateMoodFields,
  type MoodBoard, type MoodCard, type MoodMap,
} from '@inkwell/shared/modules/moodboards';
import type { ViewContext } from '../../core/modules/api.js';
import { updateViewPayload } from '../../core/modules/navigation.js';
import { FieldConflicts, formatOrdinalPosition } from '../../kernel/ui/ConflictResolution.js';
import { restoreFocus } from '../../kernel/ui/ModalFrame.js';
import { useMenuFocus } from '../../kernel/ui/useMenuFocus.js';
import { usePaneLabel } from '../../lib/pane.js';
import { useStore } from '../../lib/store.js';
import { ArchiveDialog, Lightbox, MoodDialog, RecoverCardDialog, ReleaseDialog, RepairOrderDialog } from './Dialogs.js';
import { FieldHistory, formatMoodFieldValue, Inspector, moodFieldLabels, moodFieldVersion, Note, Scalar } from './Inspector.js';
import { MoodImage, usePreview } from './Image.js';
import { history, moodGesture, stepMoodField } from './history.js';
import { mayEditMood, moodReceipt, moodReplica, useMoodBoards } from './model.js';
import type { MoodPayload } from './navigation.js';
import { mediaUrl, useMoodUploads } from './uploads.js';
import './moodboards.css';

function CardImage({ projectId, card, file, name, onPreview }: {
  projectId: string; card: MoodCard; file?: File; name: string; onPreview: (opener: HTMLElement) => void;
}) {
  const preview = usePreview(file);
  return <MoodImage src={preview ?? (card.assetId ? mediaUrl(projectId, card.assetId) : undefined)}
    alt={card.decorative ? '' : card.alt} crop={card.crop}
    recovery={!file && card.assetId ? 'If the image stays unavailable, replace it with a copy from a backup.' : undefined}
    wrap={image => <button type="button" className="mb-media mb-preview" aria-label={'Preview ' + name}
      onClick={event => onPreview(event.currentTarget)}>{image}</button>} />;
}

type Dialog = 'new' | 'section' | 'linkEntity' | 'release' | 'archive' | 'repairOrder';

export default function View({ payload, projectId, canEdit, activeTab }: ViewContext<MoodPayload>) {
  const owner = useStore(state => state.projects.find(project => project.id === projectId)?.role === 'owner');
  const [boardId, chooseBoard] = useState(payload.boardId);
  const [cardId, chooseCard] = useState(payload.cardId);
  const [dialog, setDialog] = useState<Dialog | undefined>(payload.action === 'new' ? 'new' : undefined);
  const [repairParent, setRepairParent] = useState<string | undefined>();
  const [action, setAction] = useState(payload.action);
  const [formError, setFormError] = useState('');
  const [recoveryId, setRecoveryId] = useState<string>();
  const [menu, setMenu] = useState<{ id: string; opener: HTMLElement; x: number; y: number }>();
  const [lightbox, setLightbox] = useState<{ id: string; opener: HTMLElement }>();
  const [visible, setVisible] = useState(72);
  const [search, setSearch] = useState('');
  const [linkChoice, setLinkChoice] = useState(payload.target ? moodTargetKey(payload.target) : '');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const needSources = Boolean(boardId || payload.boardId || action === 'linkEntity' || dialog === 'linkEntity');
  const { conn, doc, displayDoc, sourceReady, projection, sources } = useMoodBoards(projectId, needSources);
  const report = useCallback((message: string) => setStatus(message), []);
  const uploads = useMoodUploads(projectId, conn, report);
  const label = usePaneLabel()('Mood Boards');

  const workspaceRef = useRef<HTMLDivElement>(null);
  const savedScrollTop = useRef<number | null>(null);
  const pendingScrollRestore = useRef(false);
  const previousBoard = useRef<string>(undefined);
  const previousCard = useRef<string>(undefined);
  const boardOpener = useRef<HTMLElement>(null);
  const cardOpener = useRef<HTMLElement>(null);
  const dialogOpener = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const boardFocus = useRef<'heading' | 'list' | undefined>(undefined);
  const drag = useRef<string>(undefined);

  const scope = payload.historyDocId ?? 'moodboards';
  const board = boardId ? projection?.byBoard.get(boardId) : undefined;
  const card = cardId ? projection?.byCard.get(cardId) : undefined;
  const selected = card?.exists && card.boardId === board?.id ? card : undefined;
  const edit = Boolean(doc && sourceReady && canEdit && mayEditMood(conn) && !projection?.blocked);
  const menuFocus = useMenuFocus(menu?.opener ?? null, () => setMenu(undefined), menu);
  useLayoutEffect(() => {
    if (edit || !menu) return;
    setMenu(undefined);
    if (menu.opener.isConnected) restoreFocus(menu.opener);
    else focusCard(menu.id);
  }, [edit, menu]);
  const canRepair = Boolean(edit && conn?.state === 'synced' && !conn.provider?.hasUnsyncedChanges);
  const blockedReason = conn?.state === 'denied'
    ? 'Access to Mood Boards was denied.'
    : conn?.replacedBy
      ? 'Mood Boards updated on the server. Waiting for the latest copy.'
      : projection?.blocked
        ? 'Board storage exceeds the supported limit.'
        : (!doc || !sourceReady)
          ? 'Waiting for Mood Boards to sync before making changes.'
          : !canEdit
            ? 'Editing requires project editor access.'
            : undefined;
  const boardUploads = uploads.items.filter(item => (projection?.byCard.get(item.cardId)?.boardId ?? item.boardId) === boardId);
  const pending = new Map(boardUploads.map(item => [item.cardId, item]));
  const api = '/api/projects/' + encodeURIComponent(projectId ?? '') + '/moodboards';
  const boardUrl = boardId ? api + '/' + encodeURIComponent(boardId) : undefined;
  const editable = () => Boolean(doc && sourceReady && canEdit && mayEditMood(conn) && !projection?.blocked);
  const receiptLabel = (opId: string) => {
    const ts = moodReceipt(displayDoc, opId);
    return ts ? new Date(ts).toLocaleString() : undefined;
  };

  useLayoutEffect(() => {
    if (boardFocus.current === 'heading') heading.current?.focus({ preventScroll: true });
    if (boardFocus.current === 'list') restoreFocus(boardOpener.current?.isConnected ? boardOpener.current :
      Array.from(heading.current?.closest('.mb-workspace')?.querySelectorAll<HTMLElement>('[data-board-id]') ?? [])
        .find(element => element.dataset.boardId === previousBoard.current) ?? heading.current);
    boardFocus.current = undefined;
  }, [boardId]);

  useLayoutEffect(() => {
    if (!selected && pendingScrollRestore.current) {
      pendingScrollRestore.current = false;
      const top = savedScrollTop.current;
      if (top !== null && workspaceRef.current) {
        workspaceRef.current.scrollTop = top;
      }
      requestAnimationFrame(() => {
        if (top !== null && workspaceRef.current) workspaceRef.current.scrollTop = top;
        if (cardOpener.current?.isConnected) cardOpener.current.focus({ preventScroll: true });
        else if (previousCard.current) focusCard(previousCard.current);
        else heading.current?.focus({ preventScroll: true });
      });
    }
  }, [selected, cardId]);

  function selection(nextBoard?: string, nextCard?: string) {
    chooseBoard(nextBoard);
    chooseCard(nextCard);
    if (activeTab?.kind === 'moodboards.board') {
      updateViewPayload(activeTab.id, { kind: 'moodboards.board',
        payload: { boardId: nextBoard, cardId: nextCard, historyDocId: payload.historyDocId } });
    }
  }
  function show(next: Dialog, opener?: HTMLElement) {
    setFormError('');
    dialogOpener.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDialog(next);
  }
  function openBoard(id: string, opener: HTMLElement) {
    boardOpener.current = opener;
    previousBoard.current = id;
    boardFocus.current = 'heading';
    setVisible(72);
    selection(id);
    if (action === 'linkEntity') show('linkEntity', opener);
  }
  function closeCard() {
    previousCard.current = cardId;
    pendingScrollRestore.current = true;
    selection(boardId);
  }
  function openCard(id: string, opener: HTMLElement) {
    savedScrollTop.current = workspaceRef.current?.scrollTop ?? null;
    cardOpener.current = opener;
    selection(boardId, id);
  }
  function closeDialog() { setDialog(undefined); setAction(undefined); setFormError(''); }
  function run(fn: (origin: symbol) => void, message = 'Mood board updated', field?: string) {
    if (!doc || !edit || !editable()) { setError(blockedReason ?? 'Editing requires project editor access.'); return false; }
    try {
      moodGesture(doc, scope, fn, field);
      setError('');
      setStatus(message);
      return true;
    } catch (err) { setError((err as Error).message); return false; }
  }
  function write(map: MoodMap, id: string, field: string, value: unknown) {
    return run(origin => updateMoodFields(doc!, moodReplica(), map, id, { [field]: value }, origin),
      'Mood board updated', tupleKey([map, id, field]));
  }
  function undo(map: MoodMap, id: string, field: string, redo: boolean) {
    if (doc && editable()) stepMoodField(history(doc, scope), tupleKey([map, id, field]), redo);
  }
  function focusCard(id: string) {
    requestAnimationFrame(() => {
      const row = Array.from(grid.current?.querySelectorAll<HTMLElement>('[data-card-id]') ?? [])
        .find(item => item.dataset.cardId === id);
      const target = row?.querySelector<HTMLElement>('.mb-card-control') ?? heading.current;
      target?.focus({ preventScroll: true });
    });
  }
  async function addFiles(files: File[], replace?: string) {
    if (!doc || !board?.exists || !edit) return;
    const valid = files.filter(file => /^(image\/jpeg|image\/png|image\/webp)$/.test(file.type) && file.size > 0 && file.size <= 10 * 1024 * 1024);
    if (valid.length !== files.length) setError('Choose still JPEG, PNG or WebP images up to 10 MiB.');
    if (!valid.length) return;
    if (!replace && board.cards.length + valid.length > 2000) { setError('This board supports up to 2,000 cards.'); return; }
    const queued: { id: string; file: File }[] = [];
    if (replace) queued.push({ id: replace, file: valid[0] });
    else if (!run(origin => {
      for (const file of valid) {
        queued.push({ id: addMoodCard(doc, moodReplica(), board.id, 'image', file.name.replace(/\.[^.]+$/, '').slice(0, 500), origin), file });
      }
    }, '')) return;
    try {
      for (const { id, file } of queued) await uploads.enqueue(board.id, id, file, scope);
      setVisible(current => Math.max(current, board.cards.length + queued.length));
    } catch (err) { setError((err as Error).message); }
    setAction(undefined);
  }
  function move(id: string, parent: string, before?: string) {
    if (!doc || !edit || !editable()) { setError(blockedReason ?? 'Editing requires project editor access.'); return; }
    try {
      moodGesture(doc, scope, origin => moveMoodCard(doc, moodReplica(), id, parent, before, origin));
      setError('');
      setStatus('Card moved');
      setMenu(undefined);
      focusCard(id);
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      if (/space|dense|repair|rank|position|order/i.test(message)) {
        setRepairParent(parent);
        show('repairOrder');
      }
    }
  }
  function runRepair(parentId: string, basis: string) {
    if (!doc || !canRepair) return false;
    return run(origin => repairMoodOrder(doc, moodReplica(), 'mbCards', parentId, basis, origin), 'Card order repaired');
  }
  function contextMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, id: string) {
    if (!edit) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = 'clientX' in event && event.clientX > 0 ? event.clientX : bounds.left;
    const y = 'clientY' in event && event.clientY > 0 ? event.clientY : bounds.bottom;
    setMenu({ id, opener: event.currentTarget, x, y });
  }
  function removeCard(item: MoodCard) {
    const index = board!.cards.findIndex(card => card.id === item.id);
    const next = board!.cards[index + 1] ?? board!.cards[index - 1];
    if (!write('mbCards', item.id, 'exists', false)) return;
    setMenu(undefined);
    if (cardId === item.id) selection(boardId);
    if (next) focusCard(next.id);
    else requestAnimationFrame(() => restoreFocus(heading.current));
  }
  function cardMenu(currentBoard: MoodBoard) {
    const item = menu && projection?.byCard.get(menu.id);
    if (!edit || !menu || !item?.exists) return null;
    const parent = item.recovery ? currentBoard.id : item.placement?.parentId ?? currentBoard.id;
    const siblings = currentBoard.cards.filter(card => !card.recovery && card.placement?.parentId === parent);
    const index = siblings.findIndex(card => card.id === item.id);
    return createPortal(<div role="menu" aria-label="Card actions" className="mb-menu" ref={menuFocus.ref}
      onKeyDown={menuFocus.onKeyDown}>
      {index > 0 && <button className="menu-item" role="menuitem" onClick={() => move(item.id, parent, siblings[index - 1].id)}>Move before previous card</button>}
      {index >= 0 && index < siblings.length - 1 && <button className="menu-item" role="menuitem" onClick={() => move(item.id, parent, siblings[index + 2]?.id)}>Move after next card</button>}
      {(parent !== currentBoard.id || item.recovery) && <button className="menu-item" role="menuitem" onClick={() => move(item.id, currentBoard.id)}>Move to board</button>}
      {item.kind === 'image' && currentBoard.cards.filter(card => card.kind === 'section' && !card.recovery && card.id !== parent)
        .map(section => <button key={section.id} role="menuitem" onClick={() => move(item.id, section.id)}>Move to {section.title || 'section'}</button>)}
      <button className="menu-item" role="menuitem" onClick={() => removeCard(item)}>Delete {item.kind === 'section' ? 'section' : 'card'}</button>
      <button className="menu-item" role="menuitem" onClick={menuFocus.dismiss}>Close card actions</button>
    </div>, document.body);
  }

  const selectedOrderSummary = (() => {
    if (!board || !selected || selected.recovery) return undefined;
    const parent = selected.placement?.parentId;
    if (!parent) return undefined;
    const siblings = board.cards.filter(item => !item.recovery && item.placement?.parentId === parent);
    const idx = siblings.findIndex(item => item.id === selected.id);
    const groupName = parent === board.id
      ? (board.name || 'this board')
      : (board.cards.find(item => item.id === parent)?.title || 'section');
    return formatOrdinalPosition(idx, siblings.length, groupName);
  })();

  const renderCard = (item: MoodCard, index: number) => {
    const upload = pending.get(item.id);
    const name = item.title || (item.kind === 'section' ? 'Section ' : 'Image ') + (index + 1);
    return <div key={item.id} data-card-id={item.id} className={item.kind === 'section' ? 'mb-section' : 'mb-card'}
      draggable={edit} onDragStart={event => {
        drag.current = item.id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', item.id);
      }} onDragEnd={() => { drag.current = undefined; }}
      onDragOver={event => { if (drag.current && drag.current !== item.id) event.preventDefault(); }}
      onDrop={event => {
        const dragged = drag.current;
        if (!dragged || dragged === item.id) return;
        event.preventDefault();
        drag.current = undefined;
        move(dragged, item.placement?.parentId ?? board!.id, item.id);
      }}>
      {item.kind === 'image' && <CardImage projectId={projectId!} card={item} file={upload?.file}
        name={name} onPreview={opener => setLightbox({ id: item.id, opener })} />}
      <div className="mb-card-body">
        <div className="mb-toolbar">
          {item.kind === 'section' && <h2>{name}</h2>}
          <button type="button" className="btn mb-card-control" aria-label={'Details for ' + name} aria-current={selected?.id === item.id ? 'true' : undefined}
            onClick={event => openCard(item.id, event.currentTarget)}
            onContextMenu={event => contextMenu(event, item.id)}
            onKeyDown={event => { if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') contextMenu(event, item.id); }}>
            {item.kind === 'section' ? 'Details for ' + name : name}
          </button>
          {edit && <button type="button" className="btn" aria-label={'Actions for ' + name} aria-haspopup="menu"
            onClick={event => contextMenu(event, item.id)}>Actions</button>}
        </div>
        {item.caption && <p className="mb-note">{item.caption}</p>}
        {item.unattachedUpload && <p>Review competing images in card details.</p>}
        {item.recovery && <p>Needs recovery. Its section or board is unavailable.</p>}
        {upload && <div className="mb-toolbar"><span role="status">{uploads.status(upload)}</span>
          {edit && uploads.failed(upload) && <button type="button" className="btn" onClick={() => void uploads.retry(upload)}>Retry upload</button>}
          {edit && <button type="button" className="btn" onClick={() => void uploads.cancel(upload.id).catch(err => setError(err.message))}>Cancel upload</button>}
        </div>}
      </div>
    </div>;
  };

  const shownBoards = projection ? projection.boards.filter(item => item.name.toLowerCase().includes(search.toLowerCase())) : [];
  const deletedBoards = projection ? [...projection.byBoard.values()].filter(item => !item.exists && item.fields.has('exists')) : [];
  const recovery = board?.cards.filter(item => item.recovery) ?? [];
  const tombstones = board && projection ? [...projection.byCard.values()].filter(item => item.boardId === board.id && !item.exists && item.fields.has('exists')) : [];

  const recovering = recoveryId ? projection?.byCard.get(recoveryId) : undefined;
  const dialogs = <>
    {edit && recovering?.recovery && <RecoverCardDialog key={recovering.id} card={recovering}
      boards={projection?.boards ?? []} opener={dialogOpener.current} close={() => setRecoveryId(undefined)}
      restore={(destination, parent) => {
        if (!run(origin => restoreMoodCard(doc!, moodReplica(), recovering.id, destination, parent, origin), 'Card restored')) return false;
        setRecoveryId(undefined);
        boardFocus.current = 'heading';
        selection(destination, recovering.id);
        return true;
      }} />}
    {canEdit && (dialog === 'new' || dialog === 'section') && <MoodDialog title={dialog === 'new' ? 'New mood board' : 'Add section'}
      opener={dialogOpener.current ?? undefined} close={closeDialog}>
      {blockedReason && <p role="alert">{blockedReason}</p>}
      <form onSubmit={event => {
        event.preventDefault();
        if (!doc || !edit) { setFormError(blockedReason ?? 'Editing requires project editor access.'); return; }
        const input = event.currentTarget.elements.namedItem('name') as HTMLInputElement | null;
        const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
        if (!name) {
          setFormError(dialog === 'new' ? 'Enter a board name.' : 'Enter a section title.');
          input?.focus();
          return;
        }
        setFormError('');
        if (dialog === 'new') {
          let id: string | undefined;
          if (run(origin => { id = createMoodBoard(doc, moodReplica(), name, origin); }, 'Mood board created')) {
            selection(id); boardFocus.current = 'heading'; closeDialog();
          }
        } else if (board && run(origin => { addMoodCard(doc, moodReplica(), board.id, 'section', name, origin); }, 'Section added')) closeDialog();
      }}>
        <label className="field">{dialog === 'new' ? 'Board name' : 'Section title'}<input name="name" maxLength={dialog === 'new' ? productionLimits.name : 500} /></label>
        {formError && <p role="alert">{formError}</p>}
        <button className="btn primary" aria-disabled={!edit || (dialog === 'section' && !board?.exists)}>{dialog === 'new' ? 'Create mood board' : 'Add section'}</button>
      </form>
    </MoodDialog>}
    {canEdit && dialog === 'linkEntity' && <MoodDialog title="Link entity" close={closeDialog} opener={dialogOpener.current}>
      {(!board?.exists || blockedReason) && <p role="alert">{blockedReason || 'Choose an existing mood board before linking.'}</p>}
      <form onSubmit={event => {
        event.preventDefault();
        if (!doc || !edit || !board?.exists) { setFormError(blockedReason ?? 'Editing requires project editor access.'); return; }
        const target = sources?.choices.find(item => moodTargetKey(item.target) === linkChoice);
        if (!target) { setFormError('Choose a scene, character or location.'); return; }
        if (board.links.some(link => link.target && moodTargetKey(link.target) === linkChoice)) {
          setFormError('This entity is already linked.'); return;
        }
        setFormError('');
        if (run(origin => { addMoodLink(doc, moodReplica(), board.id, target.target, target.source.label, target.source.snapshot, origin); },
          'Entity linked')) closeDialog();
      }}>
        <label className="field">Scene, character or location<select value={linkChoice} onChange={event => { setLinkChoice(event.currentTarget.value); setFormError(''); }}>
          <option value="">{sources ? 'Choose an entity' : 'Checking project sources…'}</option>
          {sources?.choices.map(({ target, source }) => <option key={moodTargetKey(target)} value={moodTargetKey(target)}>
            {target.kind} · {source.label}
          </option>)}
        </select></label>
        {formError && <p role="alert">{formError}</p>}
        <button className="btn primary" aria-disabled={!edit || !board?.exists || !linkChoice || !sources}>Link entity</button>
      </form>
    </MoodDialog>}
    {dialog === 'release' && <ReleaseDialog board={board} projectId={projectId ?? ''} url={boardUrl} close={closeDialog}
      opener={dialogOpener.current} pending={new Set(pending.keys())} canEdit={canEdit} blockedReason={!canEdit && sourceReady && conn?.state !== 'denied' && !projection?.blocked ? undefined : blockedReason} />}
    {dialog === 'archive' && <ArchiveDialog api={api} close={closeDialog} opener={dialogOpener.current}
      owner={owner} blockedReason={!sourceReady ? 'Syncing Mood Boards…' : undefined} />}
    {canEdit && dialog === 'repairOrder' && repairParent && <RepairOrderDialog
      board={board} doc={doc} parentId={repairParent} canRepair={canRepair} blockedReason={blockedReason}
      close={closeDialog} opener={dialogOpener.current} runRepair={runRepair} />}
    {lightbox && projectId && <Lightbox board={board} projectId={projectId} initial={lightbox.id} opener={lightbox.opener}
      localImage={id => pending.get(id)?.file} close={() => setLightbox(undefined)} />}
  </>;

  if (!displayDoc || !projection || !projectId) {
    return <div className="mb-workspace" ref={workspaceRef} role="region" tabIndex={0} aria-label={label}>
      <h1>Mood Boards</h1>
      <p role="status">{conn?.state === 'denied' ? 'Access to Mood Boards was denied.' :
        conn?.state === 'offline' ? 'Mood Boards are unavailable offline.' : 'Loading Mood Boards…'}</p>
      {dialogs}
    </div>;
  }

  return <div className="mb-workspace" ref={workspaceRef} role="region" tabIndex={0} aria-label={label}
    onPaste={event => {
      if (!edit || !board?.exists) return;
      const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
      if (files.length) { event.preventDefault(); void addFiles(files); }
    }}>
    <header className="mb-header">
      {boardId && <button type="button" className="btn" onClick={() => { boardFocus.current = 'list'; selection(); }}>All mood boards</button>}
      <h1 tabIndex={-1} ref={heading}>{board?.exists ? board.name || 'Unnamed board' : 'Mood Boards'}</h1>
      <div className="mb-toolbar">
        {edit && !board?.exists && <button type="button" className="btn primary" onClick={event => show('new', event.currentTarget)}>New mood board</button>}
        {board?.exists && <>
          {edit && <><button type="button" className="btn primary" onClick={() => addInput.current?.click()}>Add images</button>
            <button type="button" className="btn" onClick={event => show('section', event.currentTarget)}>Add section</button>
            <button type="button" className="btn" onClick={event => show('linkEntity', event.currentTarget)}>Link entity</button></>}
          <button type="button" className="btn" onClick={event => show('release', event.currentTarget)}>Export or share</button>
        </>}
        <button type="button" className="btn" onClick={event => show('archive', event.currentTarget)}>Private archive</button>
      </div>
    </header>
    <div className="mb-notices">
      {!!status && <p role="status">{status}</p>}
      {!!boardUploads.length && <p role="status">Images queued for upload</p>}
      {!!error && <p role="alert">{error}</p>}
      {!sourceReady && <p role="status">Reconnecting to Mood Boards. Showing last synced copy read-only.</p>}
      {!!projection.invalid && <p>Some board data is invalid and needs recovery.</p>}
      {projection.oversizedText && <p>Merged notes exceed 20,000 characters. They remain available for export.</p>}
      {projection.blocked && <p>Board storage exceeds the supported limit.</p>}
      {board?.overflow && <p>This board exceeds 2,000 cards. Remove cards before exporting.</p>}
    </div>
    <RecoveredProductionText entries={projection.recoveredDescriptions} />
    {!board?.exists ? <section aria-label="Board list">
      {boardId && <p>This mood board was removed or is unavailable.</p>}
      {action === 'addImages' && <p>Choose a board, then add images.</p>}
      {action === 'linkEntity' && <p>Choose a board to link.</p>}
      <label className="field">Find a mood board<input value={search} onChange={event => setSearch(event.currentTarget.value)} /></label>
      {!shownBoards.length && <p>No mood boards to show.</p>}
      <ul className="mb-board-list">{shownBoards.slice(0, visible).map(item => <li key={item.id}>
        <button type="button" className="btn" data-board-id={item.id} onClick={event => openBoard(item.id, event.currentTarget)}>{item.name || 'Unnamed board'}</button>
        <span>{item.cards.length} {item.cards.length === 1 ? 'card' : 'cards'}</span>
      </li>)}</ul>
      {shownBoards.length > visible && <button type="button" className="btn" onClick={() => setVisible(visible + 72)}>Show more boards</button>}
      {edit && !!deletedBoards.length && <details><summary>Deleted mood boards</summary><ul className="mb-board-list">{deletedBoards.map(item =>
        <li key={item.id}><span>{item.name || 'Unnamed board'}</span><button type="button" className="btn" onClick={event => {
          const opener = event.currentTarget;
          if (write('mbBoards', item.id, 'exists', true)) openBoard(item.id, opener);
        }}>Restore board</button></li>)}</ul></details>}
      {!!projection.recoveredLinks.length && <details><summary>Links needing board recovery ({projection.recoveredLinks.length})</summary>
        <ul className="mb-board-list">{projection.recoveredLinks.map(link => <li key={link.id}>
          {link.label || 'Unnamed link'}
        </li>)}</ul>
      </details>}
      {!!projection.orphans.length && <details><summary>Cards needing board recovery ({projection.orphans.length})</summary>
        <ul className="mb-board-list">{projection.orphans.slice(0, visible).map(orphan => {
          const missingBoard = orphan.boardId ? projection.byBoard.get(orphan.boardId) : undefined;
          return <li key={orphan.id}>
            <span>{orphan.title || 'Untitled card'}</span>
            {orphan.assetId && <div className="mb-media"><MoodImage
              src={mediaUrl(projectId!, orphan.assetId)} alt={orphan.decorative ? '' : orphan.alt} crop={orphan.crop} /></div>}
            {orphan.caption && <p className="mb-note">{orphan.caption}</p>}
            {orphan.alt && <p>{orphan.alt}</p>}
            {orphan.attribution && <p>{orphan.attribution}</p>}
            {orphan.sourceUrl && <p>{orphan.sourceUrl}</p>}
            {edit && missingBoard && !missingBoard.exists && <button type="button" className="btn" onClick={event => {
              const opener = event.currentTarget;
              if (write('mbBoards', missingBoard.id, 'exists', true)) openBoard(missingBoard.id, opener);
            }}>Restore board</button>}
            {edit && <div className="mb-toolbar">
              <button type="button" className="btn" onClick={event => {
                dialogOpener.current = event.currentTarget;
                setRecoveryId(orphan.id);
              }}>Restore to board…</button>
              <button type="button" className="btn" onClick={event => {
                const summary = event.currentTarget.closest('details')?.querySelector('summary');
                if (write('mbCards', orphan.id, 'exists', false)) requestAnimationFrame(() =>
                  restoreFocus(summary?.isConnected ? summary : heading.current));
              }}>Dismiss</button>
            </div>}
          </li>;
        })}</ul>
        {projection.orphans.length > visible && <button type="button" className="btn" onClick={() => setVisible(visible + 72)}>Show more cards needing recovery</button>}
      </details>}
    </section> : <>
      <input type="file" aria-label="Choose board images" hidden multiple ref={addInput} accept="image/jpeg,image/png,image/webp" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        void addFiles(files);
      }} />
      <div className="mb-layout" data-inspector={!!selected}>
        <section className="mb-board" aria-label="Mood board cards">
          <details className="mb-board-details">
            <summary>Board details and links</summary>
            <FieldConflicts
              fields={board.fields}
              labels={moodFieldLabels}
              formatValue={formatMoodFieldValue}
              receipt={receiptLabel}
              resolve={edit ? (field, value) => write('mbBoards', board.id, field, value) : undefined}
            />
            <Scalar
              label="Board name"
              value={board.name}
              version={moodFieldVersion(board.fields, 'name')}
              max={120}
              save={edit ? value => write('mbBoards', board.id, 'name', value) : undefined}
              undo={edit ? redo => undo('mbBoards', board.id, 'name', redo) : undefined}
            />
            <Note doc={displayDoc} historyDoc={doc} scope={scope} id={board.id} field="description" label={label + ' description'} canEdit={edit} editable={editable} />
            <FieldHistory doc={displayDoc} fields={board.fields} />
            <ul className="mb-targets">{board.links.map(link => {
              const resolved = link.target ? sources?.resolve(link.target) : undefined;
              const changeSummary = link.changes.length > 0
                ? describeSceneChanges(link.changes, link.review, resolved?.snapshot ?? null)
                : '';
              const observedSnapshot = resolved?.snapshot;
              return <li key={link.id}>
                <span>{link.label || 'Unknown entity'} · {link.target?.kind || 'link'}</span>
                {link.status !== 'ready' && <span>{link.status === 'loading' ? ' · Checking source' : ' · Source removed'}</span>}
                {!!changeSummary && <span> · Needs review ({changeSummary})</span>}
                {edit && link.target?.kind === 'scene' && observedSnapshot && <button type="button" className="btn" onClick={() => {
                  const latest = sources?.resolve(link.target!)?.snapshot;
                  if (!latest || JSON.stringify(latest) !== JSON.stringify(observedSnapshot)) {
                    setError('The linked scene changed again. Review the updated summary and try again.');
                    return;
                  }
                  write('mbLinks', link.id, 'review', observedSnapshot);
                }}>Review scene link</button>}
                {edit && <button type="button" className="btn" onClick={event => {
                  const item = event.currentTarget.closest('li');
                  (item?.nextElementSibling?.querySelector('button') ?? item?.previousElementSibling?.querySelector('button') ??
                    event.currentTarget.closest('details')?.querySelector('summary'))?.focus();
                  write('mbLinks', link.id, 'exists', false);
                }}>Remove link</button>}
                <FieldConflicts
                  fields={link.fields}
                  labels={moodFieldLabels}
                  formatValue={formatMoodFieldValue}
                  receipt={receiptLabel}
                  resolve={edit ? (field, value) => write('mbLinks', link.id, field, value) : undefined}
                />
              </li>;
            })}</ul>
            <div className="mb-toolbar">
              {edit && board.cards.length > 1 && <button type="button" className="btn" onClick={event => {
                setRepairParent(board.id);
                show('repairOrder', event.currentTarget);
              }}>Repair card order</button>}
              {edit && <button type="button" className="btn" onClick={() => {
                if (write('mbBoards', board.id, 'exists', false)) { boardFocus.current = 'list'; selection(); }
              }}>Delete board</button>}
            </div>
          </details>
          {!board.cards.length && <p>Add images or paste them here. Add sections to group related images.</p>}
          {action === 'addImages' && <p>Use Add images to choose files for this board.</p>}
          <div className="mb-grid" ref={grid}>
            {board.cards.slice(0, visible).map((item, index) => <Fragment key={item.id}>
              {item === recovery[0] && <h2 className="mb-section" key="recovery">Cards needing recovery</h2>}
              {renderCard(item, index)}
            </Fragment>)}
          </div>
          {board.cards.length > visible && <button type="button" className="btn" onClick={() => setVisible(visible + 72)}>Show more cards</button>}
          {edit && !!tombstones.length && <details><summary>Deleted cards</summary><ul className="mb-board-list">
            {tombstones.slice(0, 72).map(item => <li key={item.id}>{item.title || 'Untitled card'}
              <button type="button" className="btn" onClick={() => { if (write('mbCards', item.id, 'exists', true)) focusCard(item.id); }}>Restore card</button></li>)}
          </ul></details>}
        </section>
        {selected && <Inspector key={selected.id} doc={displayDoc} historyDoc={doc} scope={scope} card={selected} projectId={projectId!}
          canEdit={edit} editable={editable} paneName={label} orderSummary={selectedOrderSummary}
          close={closeCard} save={(field, value) => write('mbCards', selected.id, field, value)}
          undo={(field, redo) => undo('mbCards', selected.id, field, redo)} error={setError}>
          {edit && selected.kind === 'image' && <><button type="button" className="btn" onClick={() => replaceInput.current?.click()}>Replace image</button>
            <input type="file" aria-label="Choose replacement image" hidden ref={replaceInput} accept="image/jpeg,image/png,image/webp" onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void addFiles([file], selected.id);
            }} /></>}
        </Inspector>}
      </div>
      {cardMenu(board)}
    </>}
    {!!projection.hiddenConflicts.length && <details className="mb-hidden-conflicts">
      <summary>Conflicts on removed or unlinked items ({projection.hiddenConflicts.length})</summary>
      {projection.hiddenConflicts.map(item => <section key={item.map + ':' + item.id}>
        <h3>{item.label}</h3>
        <FieldConflicts
          fields={item.fields}
          labels={moodFieldLabels}
          formatValue={formatMoodFieldValue}
          renderValue={(field, value) => field === 'assetId' && typeof value === 'string' && projectId
            ? <ImageChoice projectId={projectId} assetId={value} /> : undefined}
          receipt={receiptLabel}
          resolve={edit ? (field, value) => write(item.map, item.id, field, value) : undefined}
        />
      </section>)}
    </details>}
    {dialogs}
  </div>;
}
