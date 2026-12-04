import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type * as Y from 'yjs';
import {
  moodBoardReleaseVersion, moodOrderBasis, type MoodBoard, type MoodCard, type MoodView,
} from '@inkwell/shared/modules/moodboards';
import { ModalFocusScope, ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { RetryButton } from '../../kernel/ui/RetryControl.js';
import { MoodImage, usePreview } from './Image.js';
import { mediaUrl } from './uploads.js';
import { ReleaseCard } from './ReleaseCard.js';

export function MoodDialog({ title, close, opener, children, onKeyDown }: {
  title: string; close: () => void; opener?: HTMLElement | null; children: ReactNode; onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  return createPortal(<ModalFocusScope opener={opener}><ModalFrame className="mb-dialog" title={title} onClose={close} onKeyDown={onKeyDown}>
    <div className="modal-body">{children}</div>
  </ModalFrame></ModalFocusScope>, document.body);
}

export function RecoverCardDialog({ card, boards, opener, close, restore }: {
  card: MoodCard; boards: readonly MoodBoard[]; opener: HTMLElement | null;
  close: () => void; restore: (board: string, parent: string) => boolean;
}) {
  const [destination, setDestination] = useState(card.boardId ?? '');
  const [section, setSection] = useState('');
  const board = boards.find(item => item.id === destination) ?? boards[0];
  const sections = card.kind === 'section' ? [] : board?.cards.filter(item => item.kind === 'section' && !item.recovery) ?? [];
  const parent = sections.some(item => item.id === section) ? section : '';
  return <MoodDialog title="Restore card to board" opener={opener} close={close}>
    {board ? <form onSubmit={event => {
      event.preventDefault();
      restore(board.id, parent || board.id);
    }}>
      <label className="field">Destination board<select value={board.id} onChange={event => {
        setDestination(event.currentTarget.value);
        setSection('');
      }}>{boards.map(item => <option key={item.id} value={item.id}>{item.name || 'Unnamed board'}</option>)}</select></label>
      {sections.length > 0 && <label className="field">Destination section<select value={parent}
        onChange={event => setSection(event.currentTarget.value)}>
        <option value="">Board grid</option>
        {sections.map(item => <option key={item.id} value={item.id}>{item.title || 'Untitled section'}</option>)}
      </select></label>}
      <button type="submit" className="btn primary">Restore card</button>
    </form> : <p>Create a mood board before restoring this card.</p>}
  </MoodDialog>;
}

export function Lightbox({ board, initial, projectId, close, opener, localImage }: {
  board?: MoodBoard; initial: string; projectId: string; close: () => void; opener: HTMLElement;
  localImage: (id: string) => File | undefined;
}) {
  const [id, select] = useState(initial);
  const cards = (board?.exists ? board.cards : []).filter(card => card.kind === 'image');
  const index = cards.findIndex(card => card.id === id);
  const card = cards[index];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      select(cards[index - 1].id);
    } else if (event.key === 'ArrowRight' && index >= 0 && index < cards.length - 1) {
      event.preventDefault();
      select(cards[index + 1].id);
    }
  }

  return <MoodDialog title={card?.title || 'Image preview'} close={close} opener={opener} onKeyDown={onKeyDown}>
    <div>
      {card ? <LightboxImage card={card} file={localImage(card.id)} projectId={projectId} /> : <p>Image unavailable</p>}
      <div className="mb-toolbar">
        <button type="button" className="btn" aria-disabled={index < 1} onClick={() => { if (index > 0) select(cards[index - 1].id); }}>Previous image</button>
        <span role="status">{index >= 0 ? (index + 1) + ' of ' + cards.length : ''}</span>
        <button type="button" className="btn" aria-disabled={index < 0 || index >= cards.length - 1} onClick={() => {
          if (index >= 0 && cards[index + 1]) select(cards[index + 1].id);
        }}>Next image</button>
      </div>
    </div>
  </MoodDialog>;
}

function LightboxImage({ card, file, projectId }: { card: MoodCard; file?: File; projectId: string }) {
  const preview = usePreview(file);
  return <>
    <div className="mb-media mb-lightbox"><MoodImage src={preview ?? (card.assetId ? mediaUrl(projectId, card.assetId, 'full') : undefined)}
      alt={card.decorative ? '' : card.alt} crop={card.crop} eager /></div>
    {card.caption && <p className="mb-note">{card.caption}</p>}
    {card.attribution && <p>{card.attribution}</p>}
  </>;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'The request failed.');
  return result as T;
}

export function ReleaseDialog({ board, projectId, url, close, opener, pending, canEdit, blockedReason }: {
  board?: MoodBoard; projectId: string; url?: string; close: () => void; opener: HTMLElement | null;
  pending: ReadonlySet<string>; canEdit: boolean; blockedReason?: string;
}) {
  const [selected, setSelected] = useState(() => new Set((board?.cards ?? []).filter(card => card.kind).map(card => card.id)));
  const [targets, setTargets] = useState(false);
  const [rightsBasis, setRightsBasis] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ data: MoodView; basis: string; version: string }>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [failedAction, setFailedAction] = useState<'preview' | 'grants' | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [grants, setGrants] = useState<{ id: string; createdAt: number }[]>();
  const [link, setLink] = useState('');
  const [expiry, setExpiry] = useState('');
  const linkInput = useRef<HTMLInputElement>(null);
  const manage = useRef<HTMLButtonElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);

  const availableCards = board?.exists ? board.cards.filter(card => card.kind) : [];
  const liveIds = new Set(availableCards.map(card => card.id));
  const cards = Array.from(selected).filter(id => liveIds.has(id));
  const currentVersion = board?.exists ? moodBoardReleaseVersion(board, new Set(cards), targets) : '';
  const previewFresh = Boolean(preview && currentVersion && preview.version === currentVersion && !blockedReason);
  const previewStale = Boolean(preview && (!currentVersion || preview.version !== currentVersion));
  const rightsConfirmed = Boolean(previewFresh && preview && rightsBasis === preview.basis);
  const query = '?' + new URLSearchParams({ targets: String(targets), cards: JSON.stringify(cards) });
  const unavailable = new Set(previewFresh ? preview?.data.cards.filter(card => card.availability === 'missing').map(card => card.id) : []);
  const unsafe = availableCards.filter(card => selected.has(card.id) && card.kind === 'image' &&
    (pending.has(card.id) || unavailable.has(card.id) || !card.assetId || (!card.decorative && !card.alt.trim())));

  async function task(fn: () => Promise<void>, action?: 'preview' | 'grants') {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await fn();
      setFailedAction(null);
    } catch (err) {
      setError((err as Error).message);
      setFailedAction(action ?? null);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function loadPreview() {
    if (!url || !cards.length || !board?.exists || blockedReason) return;
    const versionAtRequest = currentVersion;
    setRightsBasis(null);
    void task(async () => {
      const result = await json<{ data: MoodView; basis: string }>(url + '/export/preview' + query);
      setPreview({ ...result, version: versionAtRequest });
      setStatus('Preview updated.');
    }, 'preview');
  }

  function loadGrants() {
    if (!url || !canEdit) return;
    void task(async () => {
      const result = await json<{ grants: { id: string; createdAt: number }[] }>(url + '/releases');
      setGrants(result.grants);
    }, 'grants');
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!url || !previewFresh || !preview || !rightsConfirmed || unsafe.length || !canEdit || blockedReason || busy) return;
    await task(async () => {
      const values = await json<{ url: string }>(url + '/releases', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cards, targets, rights: true, basis: preview.basis,
          expiresAt: expiry ? new Date(expiry).getTime() : null,
        }),
      });
      setLink(new URL(values.url, window.location.origin).href);
      setStatus('Share link created. Link creation and revocation are external actions and are not undone by Undo.');
      requestAnimationFrame(() => { linkInput.current?.focus(); linkInput.current?.select(); });
    });
  }

  return <MoodDialog title="Export or share mood board" close={close} opener={opener}>
    {(!board?.exists || blockedReason) && <p role="alert">
      {blockedReason || 'This mood board was removed or is unavailable.'}
    </p>}
    <form onSubmit={publish}>
      <fieldset><legend>Include cards</legend>
        <ul className="mb-select-cards">{availableCards.map((card, i) => <li key={card.id}>
          <label><input type="checkbox" checked={selected.has(card.id)} onChange={event => {
            const next = new Set(selected);
            if (event.currentTarget.checked) next.add(card.id);
            else next.delete(card.id);
            setSelected(next);
            setRightsBasis(null);
          }} /> {card.title || (card.kind === 'section' ? 'Section ' : 'Image ') + (i + 1)}
          {pending.has(card.id) && ' · Upload pending'}</label>
        </li>)}</ul>
      </fieldset>
      <label className="mb-check"><input type="checkbox" checked={targets} onChange={event => {
        setTargets(event.currentTarget.checked);
        setRightsBasis(null);
      }} /> Include linked entity labels</label>
      <div className="mb-toolbar">
        <button ref={previewButton} data-focus-fallback="" type="button" className="btn" aria-busy={busy}
          aria-disabled={busy || !cards.length || !board?.exists || !url || !!blockedReason}
          onClick={loadPreview}>Preview selection</button>
        {!!cards.length && !!url && board?.exists && !blockedReason && <>
          <a className="btn" href={url + '/export/csv' + query}>Download CSV</a>
          <a className="btn" href={url + '/export/pdf' + query}>Download PDF</a>
        </>}
      </div>
      {previewStale && <p role="alert">Board content or selection changed since this preview. Refresh the preview and confirm sharing rights before publishing.</p>}
      {preview && <section aria-label="Release preview"><h2>{preview.data.name}</h2>
        {!!preview.data.targets.length && <p>{preview.data.targets.join(' · ')}</p>}
        <ol className="mb-release-preview">{preview.data.cards.map(card => <li key={card.id}>
          <ReleaseCard card={card} imageUrl={id => mediaUrl(projectId, id)} />
        </li>)}</ol>
      </section>}
      {canEdit && <>
        {!!unsafe.length && <p>Finish, describe or exclude {unsafe.map(card => card.title || 'untitled image').join(', ')} before sharing.</p>}
        <label className="mb-check"><input
          type="checkbox"
          checked={rightsConfirmed}
          aria-disabled={!previewFresh}
          onClick={event => { if (!previewFresh) event.preventDefault(); }}
          onChange={event => {
            if (!previewFresh || !preview) return;
            setRightsBasis(event.currentTarget.checked ? preview.basis : null);
          }}
        /> I have permission to share these images.</label>
        <label className="field">Link expiry, optional<input type="datetime-local" value={expiry} onChange={event => setExpiry(event.currentTarget.value)} /></label>
        <div className="mb-toolbar">
          <button className="btn primary" aria-busy={busy}
            aria-disabled={busy || !rightsConfirmed || !previewFresh || !!unsafe.length || !!blockedReason}>Publish and create link</button>
          <button type="button" className="btn" ref={manage} aria-busy={busy} aria-disabled={busy || !url}
            onClick={loadGrants}>Manage links</button>
        </div>
      </>}
    </form>
    {canEdit && link && <label className="field">Share URL<input ref={linkInput} readOnly value={link} /></label>}
    {canEdit && grants && <ul className="mb-select-cards">{grants.map(grant => <li key={grant.id} data-grant-row>
      <span>{new Date(grant.createdAt).toLocaleString()}</span>
      <button type="button" className="btn" data-revoke aria-busy={busy} aria-disabled={busy} onClick={event => {
        if (!url || busy || !canEdit) return;
        const control = event.currentTarget;
        void task(async () => {
          await json(url.slice(0, url.lastIndexOf('/')) + '/grants/' + encodeURIComponent(grant.id), { method: 'DELETE' });
          if (document.activeElement === control) {
            focusAfterRowRemoval(control, '[data-grant-row]', '[data-revoke]', manage.current ?? previewButton.current);
          }
          setGrants(grants.filter(item => item.id !== grant.id));
          setStatus('Link revoked. Revocation is an external action and is not undone by Undo.');
        });
      }}>Revoke link</button>
    </li>)}</ul>}
    {error && <div className="mb-toolbar">
      <p role="alert">{error}</p>
      <RetryButton
        visible={failedAction === 'preview' || (canEdit && failedAction === 'grants')}
        busy={busy}
        label={failedAction === 'grants' ? 'Retry loading links' : 'Retry preview'}
        fallbackRef={failedAction === 'grants' ? manage : previewButton}
        onRetry={() => { if (failedAction === 'grants') loadGrants(); else loadPreview(); }}
      />
    </div>}
    <p role="status">{status}</p>
  </MoodDialog>;
}

export function ArchiveDialog({ api, close, opener, owner, blockedReason }: {
  api: string; close: () => void; opener: HTMLElement | null; owner: boolean; blockedReason?: string;
}) {
  const [file, choose] = useState<File>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const restoreButton = useRef<HTMLButtonElement>(null);

  async function restore() {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    setStatus('Restoring Mood Boards…');
    try {
      await json(api + '/archive', { method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' } });
      setStatus('Mood Boards restored. Existing public links were revoked. Restore is an external action and is not undone by Undo.');
      choose(undefined);
    } catch (err) {
      setStatus('');
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <MoodDialog title="Mood Boards archive" close={close} opener={opener}>
    <p>The ZIP includes board records and image files. Missing images keep their IDs so you can recover them later.</p>
    {blockedReason && <p role="status">{blockedReason}</p>}
    <a className="btn" href={api + '/archive'}>Download private ZIP</a>
    {owner && <form onSubmit={event => { event.preventDefault(); void restore(); }}>
      <p>Restoring replaces Mood Boards in this project and revokes its public links.</p>
      <label className="field" onClick={event => { if (busy) event.preventDefault(); }}>Choose a Mood Boards ZIP<input
        type="file"
        accept=".zip,application/zip"
        aria-disabled={busy}
        onClick={event => { if (busy) event.preventDefault(); }}
        onKeyDown={event => { if (busy && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
        onChange={event => {
          if (busy) return;
          choose(event.currentTarget.files?.[0]);
          setError('');
        }}
      /></label>
      <div className="mb-toolbar">
        <button ref={restoreButton} className="btn" aria-disabled={busy || !file} aria-busy={busy}>Restore Mood Boards</button>
        <RetryButton visible={Boolean(error && file)} busy={busy} label="Retry restore" fallbackRef={restoreButton} onRetry={() => { void restore(); }} />
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    <p role="status">{status}</p>
  </MoodDialog>;
}

export function RepairOrderDialog({
  board, doc, parentId, canRepair, blockedReason, close, opener, runRepair,
}: {
  board?: MoodBoard; doc: Y.Doc | null; parentId: string; canRepair: boolean; blockedReason?: string;
  close: () => void; opener: HTMLElement | null; runRepair: (parentId: string, basis: string) => boolean;
}) {
  const currentBasis = doc ? moodOrderBasis(doc, 'mbCards', parentId) : '';
  const [observedBasis, setObservedBasis] = useState(currentBasis);
  const [error, setError] = useState('');
  const repairButton = useRef<HTMLButtonElement>(null);
  const siblings = (board?.exists ? board.cards : [])
    .filter(card => !card.recovery && card.placement?.parentId === parentId);
  const section = parentId !== board?.id ? board?.cards.find(card => card.id === parentId) : undefined;
  const changed = Boolean(currentBasis && observedBasis && currentBasis !== observedBasis);
  const ready = Boolean(canRepair && !blockedReason && currentBasis && !changed && siblings.length > 0);

  return <MoodDialog title="Repair card order" close={close} opener={opener}>
    <p>Rebuilding card order assigns fresh spacing for {section ? `“${section.title || 'Section'}”` : (board?.name || 'this board')} while keeping the order shown below.</p>
    {blockedReason && <p role="alert">{blockedReason}</p>}
    {!canRepair && !blockedReason && <p role="alert">Reconnect and finish syncing before repairing card order.</p>}
    {changed && <div role="alert" className="mb-concurrent">
      <p>Card order changed while you were reviewing. Review the updated order before repairing.</p>
      <button type="button" className="btn" onClick={() => {
        setObservedBasis(currentBasis);
        setError('');
        requestAnimationFrame(() => repairButton.current?.focus({ preventScroll: true }));
      }}>Review updated order</button>
    </div>}
    {siblings.length > 0 ? <ol>{siblings.map((card, i) => <li key={card.id}>
      {card.title || (card.kind === 'section' ? 'Section ' : 'Image ') + (i + 1)}
    </li>)}</ol> : <p>No cards available to reorder.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="mb-toolbar">
      <button ref={repairButton} type="button" className="btn primary" aria-disabled={!ready} onClick={() => {
        if (!ready) return;
        if (runRepair(parentId, observedBasis)) close();
        else setError('Could not repair card order. Review the order and try again.');
      }}>Repair card order</button>
      <button type="button" className="btn" onClick={close}>Cancel</button>
    </div>
  </MoodDialog>;
}
