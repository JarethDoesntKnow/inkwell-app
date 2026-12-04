import { ImageChoice } from '../../kernel/ui/ImageChoice.js';
import { sourceReady } from '../../kernel/sync/index.js';
import { productionLimits, shareDisclosure } from '@inkwell/shared/kernel';
import { storyboardShareFields } from '@inkwell/shared/modules/storyboard';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical } from 'lucide-react';
import { productionText, writeFields, type Shot } from '@inkwell/shared/modules/shot-list';
import {
  createFrame, dismissRecoveredFrame, duplicateFrame, makeRecoveryGroups, moveFrame, projectStoryboard, reorderFrames, setFrameAsset, setFrameDeleted, setStoryboardTitle,
  summarizeStoryboard, type Frame, type StoryboardGroup, type StoryboardLayout, type StoryboardPdfImage,
} from '@inkwell/shared/modules/storyboard';
import type { ViewContext } from '../../core/modules/api.js';
import { openModal } from '../../core/modules/navigation.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { download } from '../../lib/api.js';
import { PaneContext, usePaneLabel } from '../../lib/pane.js';
import { allLeaves, saveLayout, useStore } from '../../lib/store.js';
import { useStoryboardActions } from './actions.js';
import { mayEdit, useStoryboard } from './data.js';
import { FrameImage, UploadPreview } from './FrameImage.js';
import { edit, history } from './history.js';
import { mediaUrl, useFrameUploads, type FrameUpload } from './media.js';
import { openShotFromStoryboard } from './navigation.js';
import { StoryboardTextInput } from './TextInput.js';
import './storyboard.css';

const emptyFilters = { query: '', scene: '', needsReview: false, missingImage: false };
export type StoryboardFilters = typeof emptyFilters;
export type StoryboardViewPayload = {
  docId: string;
  shotId?: string;
  frameId?: string;
  filters?: StoryboardFilters;
  layout?: StoryboardLayout;
  followSelection?: boolean;
};

function TitleDraft({ value, placeholder, save }: { value: string; placeholder: string; save: (next: string) => void }) {
  const [draft, setDraft] = useState<string>();
  return <label>Board title
    <input
      aria-label="Board title"
      maxLength={120}
      placeholder={placeholder}
      value={draft ?? value}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== undefined && draft !== value) save(draft);
        setDraft(undefined);
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setDraft(undefined);
      }}
    />
  </label>;
}

async function decodeImageForPdf(blob: Blob, contentType: string): Promise<StoryboardPdfImage> {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (type === 'image/png' || type === 'image/jpeg') {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: type };
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('PNG conversion failed');
    return { bytes: new Uint8Array(await png.arrayBuffer()), mime: 'image/png' };
  } finally {
    bitmap.close();
  }
}

type PdfSnapshot = {
  title: string;
  groups: StoryboardGroup[];
  layout: StoryboardLayout;
  paper: 'A4' | 'Letter';
  filters?: string;
  pendingFrames: ReadonlyMap<string, string>;
};

function recoveryLabel(frame: Frame): string {
  if (frame.deleted) return 'Deleted frame';
  if (frame.ownerStatus === 'deleted-shot') return 'Deleted shot';
  if (frame.ownerStatus === 'removed-source') return 'Shot removed from script';
  if (frame.ownerStatus === 'missing-shot') return 'Missing target shot';
  return 'Recovery';
}

export default function StoryboardView({ payload, projectId, canEdit }: ViewContext<StoryboardViewPayload>) {
  const { docId } = payload;
  const pane = useContext(PaneContext);
  const paneLabel = usePaneLabel('sidebar');
  const { source, projection, project, script } = useStoryboard(projectId, docId);
  const docName = useStore(state => state.projects.find(p => p.id === projectId)?.documents.find(d => d.id === docId)?.name) ?? 'Script';

  const [panelShotId, setPanelShotId] = useState(payload.shotId);
  const [panelFrameId, setPanelFrameId] = useState(payload.frameId);
  const [panelFilters, setPanelFilters] = useState<StoryboardFilters>(payload.filters ?? emptyFilters);
  const [panelLayout, setPanelLayout] = useState<StoryboardLayout>(payload.layout ?? 4);
  const [panelFollow, setPanelFollow] = useState(payload.followSelection === true);

  const filters = pane ? payload.filters ?? emptyFilters : panelFilters;
  const layout: StoryboardLayout = pane ? (payload.layout ?? 4) : panelLayout;
  const followSelection = pane ? payload.followSelection === true : panelFollow;
  const selectedShotId = pane ? payload.shotId : panelShotId;
  const selectedFrameId = pane ? payload.frameId : panelFrameId;
  const { query, scene, needsReview, missingImage } = filters;

  const [thumbAvailability, setThumbAvailability] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [dragging, setDragging] = useState<string>();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [moveTargetFrameId, setMoveTargetFrameId] = useState<string | null>(null);
  const [moveDestinationShotId, setMoveDestinationShotId] = useState('');
  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfLayout, setPdfLayout] = useState<StoryboardLayout>(layout);
  const [pdfPaper, setPdfPaper] = useState<'A4' | 'Letter'>('A4');
  const [pdfIncludeRecovery, setPdfIncludeRecovery] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [pdfMissingCount, setPdfMissingCount] = useState(0);
  const pdfSnapshotRef = useRef<PdfSnapshot | null>(null);

  const frameButtons = useRef(new Map<string, HTMLButtonElement>());
  const groupAddButtons = useRef(new Map<string, HTMLButtonElement>());
  const groupElements = useRef(new Map<string, HTMLElement>());
  const searchRef = useRef<HTMLInputElement>(null);
  const lastExternalShot = useRef<string | undefined>(undefined);

  const uploads = useFrameUploads(projectId ?? '', docId, project, setError, canEdit);
  const editable = canEdit && mayEdit(project);
  const allFrames = projection?.frames ?? [];
  const activeGroups = projection?.groups ?? [];
  const recovery = projection?.recovery ?? [];
  const shotById = useMemo(() => new Map((projection?.shots ?? []).map(s => [s.id, s])), [projection?.shots]);
  const current = allFrames.find(frame => frame.id === selectedFrameId);
  const currentShot = current ? shotById.get(current.shotId) : undefined;
  const boardTitle = projection?.title || (docName + ' storyboard');

  function updatePane(change: Partial<StoryboardViewPayload>) {
    if (!pane) return;
    const state = useStore.getState();
    const nextLayout = structuredClone(state.layout);
    const tab = allLeaves(nextLayout).find(leaf => leaf.id === pane.leafId)?.tabs.find(tab => tab.id === pane.tab.id);
    if (!tab) return;
    tab.payload = { ...payload, docId, ...change };
    useStore.setState({ layout: nextLayout });
    saveLayout(state.projectId, nextLayout);
  }

  const inspectorRef = useRef<HTMLElement>(null);
  const inspectorOpener = useRef<HTMLButtonElement>(null);
  const inspectRequest = useRef<string | undefined>(undefined);
  const [inspectCount, setInspectCount] = useState(0);
  useLayoutEffect(() => {
    if (!current || inspectRequest.current !== current.id) return;
    inspectRequest.current = undefined;
    const inspector = inspectorRef.current;
    const view = inspector?.closest('.sb-view');
    if (inspector && view && view.clientWidth <= 420) {
      inspector.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
    inspector?.focus({ preventScroll: true });
  }, [current?.id, inspectCount]);

  function inspectFrame(frame: Frame, opener: HTMLButtonElement) {
    inspectRequest.current = frame.id;
    selectFrame(frame.id, frame.shotId);
    inspectorOpener.current = opener;
    setInspectCount(count => count + 1);
  }

  function selectFrame(frameId?: string, shotId?: string) {
    inspectorOpener.current = null;
    if (pane) updatePane({ frameId, ...(shotId !== undefined ? { shotId: shotId || undefined } : {}) });
    else {
      setPanelFrameId(frameId);
      if (shotId !== undefined) setPanelShotId(shotId || undefined);
    }
  }

  function selectShot(shotId?: string) {
    if (pane) updatePane({ shotId });
    else setPanelShotId(shotId);
  }

  function updateFilters(next: Partial<StoryboardFilters>) {
    const updated = { ...filters, ...next };
    if (pane) updatePane({ filters: updated });
    else setPanelFilters(updated);
  }

  function updateLayout(next: StoryboardLayout) {
    if (pane) updatePane({ layout: next });
    else setPanelLayout(next);
  }

  function updateFollow(next: boolean) {
    if (pane) updatePane({ followSelection: next });
    else setPanelFollow(next);
  }

  // Follow selection (off by default): observe active shot selection in other panes for the same script.
  const externalShotId = useStore(state => {
    if (!followSelection) return undefined;
    for (const leaf of allLeaves(state.layout)) {
      if (pane && leaf.id === pane.leafId) continue;
      const tab = leaf.tabs.find(t => t.id === leaf.active);
      if (!tab || tab.docId !== docId) continue;
      if (tab.kind === 'shot-list.view' || tab.kind === 'storyboard.view') {
        const p = tab.payload as { shotId?: string } | undefined;
        if (typeof p?.shotId === 'string' && p.shotId) return p.shotId;
      }
    }
    return undefined;
  });

  useEffect(() => {
    if (!followSelection || !externalShotId || externalShotId === lastExternalShot.current) return;
    lastExternalShot.current = externalShotId;
    selectShot(externalShotId);
    groupElements.current.get(externalShotId)?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followSelection, externalShotId]);

  const thumbUrl = (assetId: string) => mediaUrl(projectId ?? '', assetId, 'thumb');
  const recordThumbnail = (url: string, available: boolean) => {
    setThumbAvailability(current => current[url] === available ? current : { ...current, [url]: available });
  };
  const uncheckedThumbnails = missingImage
    ? [...new Set(activeGroups.flatMap(group => group.frames.flatMap(frame => frame.assetId ? [thumbUrl(frame.assetId)] : [])))]
      .filter(url => thumbAvailability[url] === undefined)
    : [];

  const filteredGroups = useMemo<StoryboardGroup[]>(() => {
    const q = query.trim().toLowerCase();
    const result: StoryboardGroup[] = [];
    for (const group of activeGroups) {
      if (scene && group.shot.sceneId !== scene) continue;
      if (needsReview && group.shot.flags.length === 0) continue;
      const shotText = (group.shot.label + ' ' + group.shot.title + ' ' + (group.shot.scene?.heading ?? '')).toLowerCase();
      const shotMatchesQuery = !q || shotText.includes(q);
      let frames = group.frames;
      if (missingImage) frames = frames.filter(frame => frame.assetId === null || thumbAvailability[mediaUrl(projectId ?? '', frame.assetId)] === false);
      if (q && !shotMatchesQuery) {
        frames = frames.filter(frame => (frame.caption + '\n' + frame.alt + '\n' + frame.label).toLowerCase().includes(q));
      }
      if (missingImage) {
        if (group.frames.length === 0) {
          if (shotMatchesQuery) result.push({ shot: group.shot, frames: [] });
        } else if (frames.length > 0) {
          result.push({ shot: group.shot, frames });
        }
        continue;
      }
      if (q && !shotMatchesQuery && frames.length === 0) continue;
      result.push({ shot: group.shot, frames });
    }
    return result;
  }, [activeGroups, query, scene, needsReview, missingImage, projectId, thumbAvailability]);

  const summary = useMemo(() => summarizeStoryboard(filteredGroups, {
    pendingFrameIds: new Set(uploads.rows.map(item => item.frameId)),
  }), [filteredGroups, uploads.rows]);
  const visibleFrames = useMemo(() => filteredGroups.flatMap(g => g.frames), [filteredGroups]);

  const previewIndex = previewId ? visibleFrames.findIndex(f => f.id === previewId) : -1;
  const previewFrame = previewIndex >= 0 ? visibleFrames[previewIndex] : (previewId ? allFrames.find(f => f.id === previewId) ?? null : null);
  const previewShot = previewFrame ? shotById.get(previewFrame.shotId) : undefined;
  useEffect(() => {
    if (!previewId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'ArrowLeft' && previewIndex > 0) {
        event.preventDefault();
        setPreviewId(visibleFrames[previewIndex - 1].id);
      } else if (event.key === 'ArrowRight' && previewIndex >= 0 && previewIndex < visibleFrames.length - 1) {
        event.preventDefault();
        setPreviewId(visibleFrames[previewIndex + 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewId, previewIndex, visibleFrames]);

  function run(action: (origin: symbol) => void, texts: import('yjs').Text[] = []) {
    if (!project || (!canEdit || !mayEdit(project))) return setError('Editing access has changed.');
    setError('');
    try { edit(project.ydoc, docId, action, texts); return true; }
    catch (exception) { setError((exception as Error).message); return false; }
  }

  function addFrame(shotId: string, file?: File) {
    if (!project || (!canEdit || !mayEdit(project))) return setError('Editing access has changed.');
    setError('');
    const group = activeGroups.find(g => g.shot.id === shotId);
    let newId = '';
    try {
      edit(project.ydoc, docId, origin => {
        newId = createFrame(project.ydoc, docId, shotId, {
          scopeTexts: texts => history(project.ydoc, docId).addToScope(texts),
        }, origin);
      });
      selectFrame(newId, shotId);
      setMessage('Added frame to shot ' + (group?.shot.label || '') + '.');
      if (file && newId) {
        const frame = projectStoryboard(project.ydoc, docId, source).frames.find(item => item.id === newId);
        void uploads.add(newId, null, file, frame?.assetOperation);
      }
    } catch (exception) {
      setError((exception as Error).message);
    }
  }

  function duplicate(frame: Frame) {
    if (!project || (!canEdit || !mayEdit(project))) return setError('Editing access has changed.');
    setError('');
    let newId = '';
    try {
      edit(project.ydoc, docId, origin => {
        newId = duplicateFrame(project.ydoc, docId, frame.id, {
          origin,
          scopeTexts: texts => history(project.ydoc, docId).addToScope(texts),
        });
      });
      selectFrame(newId, frame.shotId);
      setMessage('Duplicated frame ' + (frame.label || '') + '.');
    } catch (exception) {
      setError((exception as Error).message);
    }
  }

  function reorderInShot(frame: Frame, target: Frame) {
    if (!project || (!canEdit || !mayEdit(project)) || frame.id === target.id) return;
    if (frame.shotId !== target.shotId) {
      const targetGroup = activeGroups.find(g => g.shot.id === target.shotId);
      if (!targetGroup) return;
      const to = targetGroup.frames.indexOf(target);
      if (to < 0) return;
      run(origin => {
        reorderFrames(project.ydoc, docId, frame.id, target.shotId, to, origin);
        setMessage('Moved frame to shot ' + targetGroup.shot.label + '.');
      });
      selectFrame(frame.id, target.shotId);
      return;
    }
    const group = activeGroups.find(g => g.shot.id === frame.shotId);
    if (!group) return;
    const from = group.frames.indexOf(frame);
    const to = group.frames.indexOf(target);
    if (from < 0 || to < 0) return;
    run(origin => {
      reorderFrames(project.ydoc, docId, frame.id, frame.shotId, to, origin);
      setMessage('Frame moved to position ' + (to + 1) + '.');
    });
  }

  function stepFrame(frame: Frame, amount: number) {
    const group = activeGroups.find(g => g.shot.id === frame.shotId);
    if (!group) return;
    const target = group.frames[group.frames.indexOf(frame) + amount];
    if (target) reorderInShot(frame, target);
  }

  function deleteFrame(frame: Frame) {
    const group = activeGroups.find(g => g.shot.id === frame.shotId);
    const idx = group ? group.frames.findIndex(item => item.id === frame.id) : -1;
    const nextFrame = group && idx >= 0 ? (group.frames[idx + 1] ?? group.frames[idx - 1]) : undefined;
    run(origin => {
      setFrameDeleted(project!.ydoc, docId, frame.id, true, origin);
      setMessage('Frame ' + (frame.label || '') + ' moved to Recovery.');
    });
    if (selectedFrameId === frame.id) selectFrame(nextFrame?.id, frame.shotId);
    queueMicrotask(() => {
      const target = (nextFrame && frameButtons.current.get(nextFrame.id))
        ?? groupAddButtons.current.get(frame.shotId)
        ?? searchRef.current;
      target?.focus();
    });
  }

  function focusRestoredFrame(shotId: string, frameId?: string) {
    requestAnimationFrame(() => {
      const target = (frameId && frameButtons.current.get(frameId))
        || groupAddButtons.current.get(shotId)
        || searchRef.current;
      target?.focus();
    });
  }

  function restoreFrame(frame: Frame) {
    if (!run(origin => {
      setFrameDeleted(project!.ydoc, docId, frame.id, false, origin);
      setMessage('Frame restored.');
    })) return;
    selectFrame(frame.id, frame.shotId);
    focusRestoredFrame(frame.shotId, frame.id);
  }

  function restoreOwnerShot(shotId: string) {
    if (!run(origin => {
      writeFields(project!.ydoc, docId, [['shotFields', shotId, 'deleted', false]], origin);
      setMessage('Shot restored with its frames.');
    })) return;
    focusRestoredFrame(shotId);
  }

  function openMoveModal(frame: Frame) {
    const firstChoice = activeGroups.find(g => g.shot.id !== frame.shotId)?.shot.id ?? activeGroups[0]?.shot.id ?? '';
    setMoveDestinationShotId(firstChoice);
    setMoveTargetFrameId(frame.id);
  }

  function confirmMove() {
    if (!project || (!canEdit || !mayEdit(project)) || !moveTargetFrameId || !moveDestinationShotId) return;
    const frame = allFrames.find(f => f.id === moveTargetFrameId);
    const targetGroup = activeGroups.find(g => g.shot.id === moveDestinationShotId);
    if (!frame || !targetGroup) return;
    const before = targetGroup.frames.at(-1)?.position ?? null;
    if (!run(origin => {
      if (frame.deleted) setFrameDeleted(project.ydoc, docId, frame.id, false, origin);
      moveFrame(project.ydoc, docId, frame.id, targetGroup.shot.id, before, null, origin);
      setMessage('Frame moved to shot ' + targetGroup.shot.label + '.');
    })) return;
    setMoveTargetFrameId(null);
    selectFrame(frame.id, targetGroup.shot.id);
    focusRestoredFrame(targetGroup.shot.id, frame.id);
  }

  function openPdfModal() {
    setPdfLayout(layout);
    setPdfError('');
    setPdfMissingCount(0);
    pdfSnapshotRef.current = null;
    setPdfOpen(true);
  }

  async function runPdfExport(allowPlaceholders: boolean, reuseSnapshot = false) {
    if (!projectId || pdfBusy) return;
    setPdfBusy(true);
    setPdfError('');
    try {
      const filterNames = [
        scene ? source?.snapshots.get(scene)?.heading : '',
        query,
        needsReview ? 'Needs review' : '',
        missingImage ? 'Missing image' : '',
        pdfIncludeRecovery && recovery.length > 0 ? 'Includes recovery' : '',
      ].filter(Boolean);
      const pendingFrames = new Map<string, string>();
      for (const frame of [...filteredGroups.flatMap(group => group.frames), ...(pdfIncludeRecovery ? recovery : [])]) {
        const pending = uploads.forFrame(frame.id);
        if (pending) pendingFrames.set(frame.id, pending.label);
      }
      const snapshot: PdfSnapshot = (reuseSnapshot && pdfSnapshotRef.current) ? pdfSnapshotRef.current : {
        title: boardTitle,
        groups: [
          ...filteredGroups.map(g => ({ shot: g.shot, frames: [...g.frames] })),
          ...(pdfIncludeRecovery && recovery.length > 0 ? makeRecoveryGroups(recovery, shotById) : []),
        ],
        layout: pdfLayout,
        paper: pdfPaper,
        filters: filterNames.join(' / ') || undefined,
        pendingFrames,
      };
      pdfSnapshotRef.current = snapshot;

      const { storyboardPdf } = await import('@inkwell/shared/modules/storyboard');
      const loadFont = async (file: string) => {
        const response = await fetch('/fonts/' + file);
        if (!response.ok) throw new Error('The PDF font could not be loaded. Try again.');
        return new Uint8Array(await response.arrayBuffer());
      };

      const neededAssets = new Set<string>();
      for (const group of snapshot.groups) {
        for (const frame of group.frames) if (frame.assetId) neededAssets.add(frame.assetId);
      }

      const loadedImages = new Map<string, StoryboardPdfImage | null>();
      const failedAssets: string[] = [];
      for (const assetId of neededAssets) {
        try {
          const response = await fetch(mediaUrl(projectId, assetId, 'full'), { cache: 'no-store' });
          if (!response.ok) {
            if (response.status !== 404) failedAssets.push(assetId);
            loadedImages.set(assetId, null);
            continue;
          }
          const blob = await response.blob();
          loadedImages.set(assetId, await decodeImageForPdf(blob, response.headers.get('content-type') ?? blob.type));
        } catch {
          failedAssets.push(assetId);
          loadedImages.set(assetId, null);
        }
      }

      if (failedAssets.length > 0 && !allowPlaceholders) {
        setPdfMissingCount(failedAssets.length);
        setPdfError(
          failedAssets.length === 1
            ? '1 required frame image could not be loaded. Retry or choose Export with placeholders.'
            : `${failedAssets.length} required frame images could not be loaded. Retry or choose Export with placeholders.`,
        );
        return;
      }

      const bytes = await storyboardPdf(snapshot.groups, snapshot.title, loadFont, {
        layout: snapshot.layout,
        paper: snapshot.paper,
        filters: snapshot.filters,
        images: loadedImages,
        pendingFrames: snapshot.pendingFrames,
      });
      download('storyboard.pdf', bytes, 'application/pdf');
      setPdfMissingCount(0);
      setPdfOpen(false);
    } catch (exception) {
      setPdfError((exception as Error).message || 'Could not generate storyboard PDF.');
    } finally {
      setPdfBusy(false);
    }
  }

  async function exportPackage() {
    setError('');
    try {
      const result = await fetch('/api/docs/' + encodeURIComponent(docId) + '/export/production-package');
      if (!result.ok) {
        const body = await result.json().catch(() => null);
        throw new Error(body?.error || 'Could not export the production package.');
      }
      download(docName + '.inkwell-production.zip', await result.blob(), 'application/zip');
    } catch (exception) { setError((exception as Error).message); }
  }

  const openSource = () => useStore.getState().openTab({ kind: 'script', docId });
  const share = () => openModal({
    kind: 'share.links',
    payload: {
      resource: {
        kind: 'storyboard',
        disclosure: shareDisclosure(storyboardShareFields, true) + ' It does not include script text, shot notes, shot reference images or recovery items. Changes appear when the link reloads.',
        docId,
        title: 'Storyboard for ' + docName,
      },
    },
  });

  const defaultShotId = selectedShotId && activeGroups.some(g => g.shot.id === selectedShotId)
    ? selectedShotId
    : activeGroups[0]?.shot.id;

  useStoryboardActions(pane?.tab.id, {
    add: editable && defaultShotId ? () => addFrame(defaultShotId) : undefined,
    duplicate: current && editable && !current.deleted ? () => duplicate(current) : undefined,
    delete: current && editable && !current.deleted ? () => deleteFrame(current) : undefined,
    restore: current && editable && current.deleted ? () => restoreFrame(current) : undefined,
    move: current && editable && activeGroups.length > 0 ? () => openMoveModal(current) : undefined,
    earlier: current && editable && !current.deleted ? () => stepFrame(current, -1) : undefined,
    later: current && editable && !current.deleted ? () => stepFrame(current, 1) : undefined,
    pdf: projection && !projection.warnings ? openPdfModal : undefined,
    share: editable ? share : undefined,
  });

  if (!source || !projection || !project || !sourceReady(project, true)) {
    const blocked = [script?.state, project?.state].some(state => state === 'denied' || state === 'error');
    return <div className="panel"><div className="view-body"><h1>Storyboard</h1>
      <p role="status">{blocked ? 'Source unavailable. Check your project access and reopen the storyboard.' : 'Loading storyboard and script…'}</p>
    </div></div>;
  }

  function renderFrameMedia(frame: Frame, variant: 'thumb' | 'full', options?: { keepAttached?: boolean; className?: string; showUploadStatus?: boolean }) {
    const queued = uploads.forFrame(frame.id);
    const showAttached = !!frame.assetId && (!queued || options?.keepAttached);
    const thumb = frame.assetId && thumbUrl(frame.assetId);
    return <>
      {showAttached && frame.assetId && projectId
        ? <FrameImage src={mediaUrl(projectId, frame.assetId, variant)} alt={frame.alt} className={options?.className}
            onAvailable={variant === 'thumb' && thumb ? () => recordThumbnail(thumb, true) : undefined}
            onUnavailable={variant === 'thumb' && thumb ? () => recordThumbnail(thumb, false) : undefined} />
        : queued ? <UploadPreview file={queued.file} className={options?.className} />
          : <div className="sb-blank">Blank frame</div>}
      {queued && <span className="sb-badge sb-media-status">{options?.showUploadStatus && queued.status ? queued.status : queued.label}</span>}
    </>;
  }

  function renderUploadStatus(item: FrameUpload) {
    const conflictAsset = uploads.conflicts[item.id];
    const failure = uploads.failures[item.id];
    const uploading = uploads.pending.has(item.id);
    return <div key={item.id} className="sb-upload-box" role="status">
      <div className="sb-frame-media"><UploadPreview file={item.file} /></div>
      <p>{item.file.name} · {conflictAsset ? 'Conflict: a newer image is attached' : uploading ? 'Uploading…' : failure || 'Queued offline'}</p>
      <div className="row wrap">
        {conflictAsset && editable && <>
          <button className="btn small primary" onClick={() => uploads.useUploaded(item)}>Use uploaded image</button>
          <button className="btn small" onClick={() => uploads.keepCurrent(item.id)}>Keep current image</button>
        </>}
        {!conflictAsset && editable && <button className="btn small" onClick={() => uploads.retry(item)}>Retry</button>}
        {(!conflictAsset || !editable) && <button className="btn small" onClick={() => uploads.cancel(item.id)}>Cancel upload</button>}
      </div>
    </div>;
  }

  const pendingExportCount = [...filteredGroups.flatMap(group => group.frames), ...(pdfIncludeRecovery ? recovery : [])]
    .filter(frame => uploads.forFrame(frame.id)).length;
  const captionText = current && productionText(project.ydoc, 'frameCaption', docId, current.id);
  const altText = current && productionText(project.ydoc, 'frameAlt', docId, current.id);
  const moveFrameRecord = moveTargetFrameId ? allFrames.find(f => f.id === moveTargetFrameId) : null;

  return <div className="panel sb-view">
    <div className="view-header sb-toolbar">
      <h1>{boardTitle}</h1>
      <button className="btn small" onClick={openSource}>Open script</button>
      <button className="btn small" onClick={() => openShotFromStoryboard(docId, selectedShotId)}>Open shot list</button>
      <button className="btn small" aria-disabled={!!projection.warnings} onClick={() => { if (!projection.warnings) openPdfModal(); }}>Export PDF</button>
      <button className="btn small" aria-disabled={!!projection.warnings} onClick={() => { if (!projection.warnings) void exportPackage(); }}>Export package</button>
      {editable && <button className="btn small" onClick={share}>Manage share links</button>}
    </div>

    <div className="sb-filters">
      {editable && <TitleDraft
        value={projection.title}
        placeholder={docName + ' storyboard'}
        save={value => run(origin => setStoryboardTitle(project.ydoc, docId, value, origin))}
      />}
      <label>Search
        <input ref={searchRef} value={query} onChange={event => updateFilters({ query: event.target.value })} />
      </label>
      <label>Scene
        <select value={scene} onChange={event => updateFilters({ scene: event.target.value })}>
          <option value="">All scenes</option>
          {source.scenes.map(item => <option value={item.id} key={item.id}>{item.number} {item.heading}</option>)}
        </select>
      </label>
      <label>Columns
        <select value={layout} onChange={event => updateLayout(Number(event.target.value) as StoryboardLayout)}>
          <option value={2}>2 per row</option>
          <option value={4}>4 per row</option>
          <option value={6}>6 per row</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={needsReview} onChange={event => updateFilters({ needsReview: event.target.checked })} /> Needs review
      </label>
      <label className="check">
        <input type="checkbox" checked={missingImage} onChange={event => updateFilters({ missingImage: event.target.checked })} /> Missing image
      </label>
      <label className="check">
        <input type="checkbox" checked={followSelection} onChange={event => updateFollow(event.target.checked)} /> Follow selection
      </label>
    </div>

    <p className="sb-summary" role="status">
      {summary.shotCount} {summary.shotCount === 1 ? 'shot' : 'shots'} · {summary.frameCount} {summary.frameCount === 1 ? 'frame' : 'frames'} · {summary.blankFrameCount} blank · {summary.emptyShotCount} empty {summary.emptyShotCount === 1 ? 'shot' : 'shots'}
      {editable ? <span> · {project.state === 'synced' ? 'Saved' : project.state === 'offline' ? 'Offline' : 'Syncing'}</span> : <span> · View-only access</span>}
    </p>

    {projection.oversizedText > 0 && <p role="status">Production text is over the limit.</p>}
    {projection.warnings > 0 && <p role="alert">Some storyboard data needs repair. Exports are paused until it is repaired.</p>}
    {error && <p role="alert">{error}</p>}
    <span className="sr-only" aria-live="polite">{message}</span>

    <div className="sb-body">
      <div hidden>
        {uncheckedThumbnails.map(url => <img key={url} src={url} alt=""
          onLoad={() => recordThumbnail(url, true)} onError={() => recordThumbnail(url, false)} />)}
      </div>
      <section aria-label={paneLabel('Storyboard')} className="sb-groups">
        {filteredGroups.length > 0 ? filteredGroups.map(group => {
          const isSelectedShot = selectedShotId === group.shot.id;
          return <article
            key={group.shot.id}
            ref={el => { if (el) groupElements.current.set(group.shot.id, el); else groupElements.current.delete(group.shot.id); }}
            className={`sb-group ${isSelectedShot ? 'sb-group-active' : ''}`}
            onDragOver={event => { if (dragging && editable) event.preventDefault(); }}
            onDrop={event => {
              if (!dragging || !editable) return;
              const dragged = allFrames.find(f => f.id === dragging);
              if (!dragged || dragged.shotId === group.shot.id) return;
              event.preventDefault();
              const before = group.frames.at(-1)?.position ?? null;
              run(origin => {
                moveFrame(project.ydoc, docId, dragged.id, group.shot.id, before, null, origin);
                setMessage('Moved frame to shot ' + group.shot.label + '.');
              });
              selectFrame(dragged.id, group.shot.id);
              setDragging(undefined);
            }}
          >
            <div className="sb-group-head">
              <div>
                <h2>{group.shot.label} {group.shot.title || 'Untitled'}</h2>
                <p className="mono sb-group-meta">{group.shot.scene?.heading ?? 'Source unavailable'}</p>
              </div>
              <div className="row wrap">
                {group.shot.flags.length > 0 && <>
                  <span className="sb-badge">Needs review: {group.shot.flags.map(flag => flag.replaceAll('-', ' ')).join(', ')}</span>
                  <button className="btn small" onClick={() => openShotFromStoryboard(docId, group.shot.id)}>Review in shot inspector</button>
                </>}
                {editable && <>
                  <button
                    className="btn small"
                    ref={el => { if (el) groupAddButtons.current.set(group.shot.id, el); else groupAddButtons.current.delete(group.shot.id); }}
                    onClick={() => addFrame(group.shot.id)}
                  >Add blank frame</button>
                  <label className="btn small sb-file-btn">Add image frame
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label={`Add image frame to ${group.shot.label}`}
                      onChange={event => {
                        const file = event.target.files?.[0];
                        if (file) addFrame(group.shot.id, file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                </>}
              </div>
            </div>

            {group.frames.length === 0
              ? <p className="sb-empty-shot">Empty shot — no frames yet.{editable ? ' Use Add blank frame or Add image frame to begin.' : ''}</p>
              : <div className="sb-grid" style={{ '--sb-cols': layout } as CSSProperties}>
                  {group.frames.map(frame => {
                    return <div
                      key={frame.id}
                      className={`sb-card ${selectedFrameId === frame.id ? 'sb-card-selected' : ''}`}
                      onDragOver={event => { if (dragging && editable) event.preventDefault(); }}
                      onDrop={event => {
                        if (!dragging || !editable) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const item = allFrames.find(f => f.id === dragging);
                        if (item) reorderInShot(item, frame);
                        setDragging(undefined);
                      }}
                    >
                      <div className="sb-card-head">
                        {editable && <span
                          className="sb-drag"
                          draggable
                          role="img"
                          aria-label={`Drag frame ${frame.label} to reorder`}
                          onDragStart={event => { setDragging(frame.id); event.dataTransfer.setData('text/plain', frame.id); }}
                          onDragEnd={() => setDragging(undefined)}
                        ><GripVertical size={14} /></span>}
                        <h3 className="mono grow">{frame.label}</h3>
                        <button
                          className="btn small"
                          ref={el => { if (el) frameButtons.current.set(frame.id, el); else frameButtons.current.delete(frame.id); }}
                          aria-pressed={selectedFrameId === frame.id}
                          onClick={event => inspectFrame(frame, event.currentTarget)}
                        >Inspect</button>
                      </div>
                      <div className="sb-frame-media">
                        {renderFrameMedia(frame, 'thumb', { showUploadStatus: true })}
                      </div>
                      <p className="sb-caption sb-card-caption">{frame.caption || 'No caption'}</p>
                      <div className="row wrap">
                        <button className="btn small" onClick={() => { selectFrame(frame.id, group.shot.id); setPreviewId(frame.id); }}>Preview</button>
                      </div>
                    </div>;
                  })}
                </div>}
          </article>;
        }) : <div className="col">
          <p className="muted">
            {!source.scenes.length
              ? (editable ? 'Add a scene heading in the script to start storyboarding.' : 'This script has no scenes yet.')
              : source.scenes.every(s => s.omitted || s.cut)
                ? (editable ? 'Every scene is omitted or cut. Restore a scene in the script to view its storyboard.' : 'Every scene in this script is omitted or cut.')
                : activeGroups.length > 0
                  ? 'No shots or frames match these filters.'
                  : (editable ? 'No shots yet. Create shots in the Shot list to start adding storyboard frames.' : 'No shots have been added to this script yet.')}
          </p>
          {activeGroups.length > 0 && <button className="btn small" style={{ width: 'fit-content' }} onClick={() => { updateFilters(emptyFilters); searchRef.current?.focus(); }}>Clear filters</button>}
          {activeGroups.length === 0 && source.scenes.some(s => !s.omitted && !s.cut) && (
            <button className="btn small" style={{ width: 'fit-content' }} onClick={() => openShotFromStoryboard(docId)}>Open shot list</button>
          )}
        </div>}

        {recovery.length > 0 && <section className="sb-recovery" aria-label={paneLabel('Recovery')}>
          <h2>Recovery ({recovery.length})</h2>
          <p className="muted">Frames whose shot was deleted or removed, or frames deleted from the board. Nothing is lost until the project is deleted.</p>
          <div className="sb-grid" style={{ '--sb-cols': Math.min(layout, 4) } as CSSProperties}>
            {recovery.map(frame => <div key={frame.id} className={`sb-card ${selectedFrameId === frame.id ? 'sb-card-selected' : ''}`}>
              <div className="sb-card-head">
                <h3 className="mono grow">{frame.label || 'Frame ' + frame.id.slice(0, 6)}</h3>
                <button className="btn small" aria-pressed={selectedFrameId === frame.id} ref={el => { if (el) frameButtons.current.set(frame.id, el); else frameButtons.current.delete(frame.id); }} onClick={event => inspectFrame(frame, event.currentTarget)}>Inspect</button>
              </div>
              <span className="sb-badge">{recoveryLabel(frame)}</span>
              <div className="sb-frame-media">
                {renderFrameMedia(frame, 'thumb')}
              </div>
              <p className="sb-caption sb-card-caption">{frame.caption || 'No caption'}</p>
              {editable && <div className="row wrap">
                {frame.deleted && frame.ownerStatus === 'active' && (
                  <button className="btn small" onClick={() => restoreFrame(frame)}>Restore frame</button>
                )}
                {frame.ownerStatus === 'deleted-shot' && (
                  <button className="btn small" onClick={() => restoreOwnerShot(frame.shotId)}>Restore shot</button>
                )}
                {activeGroups.length > 0 && (
                  <button className="btn small" onClick={() => openMoveModal(frame)}>Move to shot</button>
                )}
                {frame.incomplete && <button className="btn small" onClick={() => {
                  if (!run(origin => dismissRecoveredFrame(project.ydoc, docId, frame.id, origin))) return;
                  if (selectedFrameId === frame.id) selectFrame(undefined);
                  searchRef.current?.focus();
                }}>Dismiss</button>}
              </div>}
            </div>)}
          </div>
        </section>}
      </section>

      {current && <section className="sb-inspector" ref={inspectorRef} tabIndex={-1} aria-label={paneLabel('Frame inspector')} key={current.id}>
        <div className="row wrap">
          <h2 className="grow">{current.label || 'Recovery frame'}</h2>
          <button className="btn small" onClick={() => setPreviewId(current.id)}>Preview</button>
          <button className="btn small" onClick={() => { const opener = inspectorOpener.current;
            (opener?.isConnected ? opener : frameButtons.current.get(current.id) ?? searchRef.current)?.focus();
            inspectorOpener.current = null;
            selectFrame(undefined); }}>Close inspector</button>
        </div>
        <p className="mono">
          {currentShot ? `${currentShot.label} ${currentShot.title || 'Untitled'}` : 'Missing target shot'}
          {' · '}
          {currentShot?.scene?.heading ?? currentShot?.saved?.heading ?? 'Source unavailable'}
        </p>
        {current.deleted && <span className="sb-badge">Deleted frame</span>}
        {!current.deleted && current.ownerStatus !== 'active' && <span className="sb-badge">{recoveryLabel(current)}</span>}
        {currentShot && currentShot.flags.length > 0 && <div className="row wrap">
          <span className="sb-badge">Shot needs review: {currentShot.flags.map(flag => flag.replaceAll('-', ' ')).join(', ')}</span>
          <button className="btn small" onClick={() => openShotFromStoryboard(docId, current.shotId)}>Open shot inspector</button>
        </div>}

        <div className="sb-frame-media">
          {renderFrameMedia(current, 'full', { keepAttached: true })}
        </div>

        <div className="row wrap">
          {editable && !current.deleted && current.ownerStatus === 'active' && <>
            <button className="btn small" onClick={() => stepFrame(current, -1)}>Move earlier</button>
            <button className="btn small" onClick={() => stepFrame(current, 1)}>Move later</button>
            <button className="btn small" aria-disabled={!activeGroups.length} onClick={() => { if (activeGroups.length) openMoveModal(current); }}>Move to shot</button>
            <button className="btn small" onClick={() => duplicate(current)}>Duplicate frame</button>
            <button className="btn small" onClick={() => deleteFrame(current)}>Delete frame</button>
          </>}
          {editable && current.deleted && current.ownerStatus === 'active' && (
            <button className="btn small" onClick={() => restoreFrame(current)}>Restore frame</button>
          )}
          {editable && current.ownerStatus === 'deleted-shot' && (
            <button className="btn small" onClick={() => restoreOwnerShot(current.shotId)}>Restore shot</button>
          )}
          {editable && (current.deleted || current.ownerStatus !== 'active') && activeGroups.length > 0 && (
            <button className="btn small" onClick={() => openMoveModal(current)}>Move to shot</button>
          )}
        </div>

        {!!current.assetConflicts?.length && <div>
          <p role="status">Conflicting image choices</p>
          {editable && !current.deleted && !current.incomplete && <button className="btn small"
            onClick={() => run(origin => setFrameAsset(project.ydoc, docId, current.id, current.assetId, origin))}>Keep current image</button>}
          {current.assetId && projectId && <ImageChoice projectId={projectId} assetId={current.assetId} />}
          {current.assetConflicts.map((assetId, index) => <div key={assetId}>
            {projectId && <ImageChoice projectId={projectId} assetId={assetId} />}
            {editable && !current.deleted && !current.incomplete && <button className="btn small"
              onClick={() => run(origin => setFrameAsset(project.ydoc, docId, current.id, assetId, origin))}>Use alternate image {index + 1}</button>}
          </div>)}
        </div>}
        {editable && !current.deleted ? <>
          {captionText && <label>Caption
            <StoryboardTextInput history={history(project.ydoc, docId)} text={captionText} label="Caption" max={productionLimits.localNote} editable={() => canEdit && mayEdit(project)} rows={4} />
          </label>}
          {altText && <label>Image description (alt text)
            <StoryboardTextInput history={history(project.ydoc, docId)} text={altText} label="Image description (alt text)" max={productionLimits.localAlt} editable={() => canEdit && mayEdit(project)} rows={2} />
          </label>}
          <label>{current.assetId ? 'Replace image' : 'Add image'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={current.assetId ? 'Replace image' : 'Add image'}
              onChange={event => {
                const file = event.target.files?.[0];
                if (file) void uploads.add(current.id, current.assetId, file, current.assetOperation);
                event.target.value = '';
              }}
            />
          </label>
          {current.assetId && (
            <button className="btn small" onClick={() => run(origin => setFrameAsset(project.ydoc, docId, current.id, null, origin))}>
              Remove image
            </button>
          )}
        </> : <>
          <div>
            <strong>Caption</strong>
            <p className="sb-caption">{current.caption || 'No caption'}</p>
          </div>
          <div>
            <strong>Image description (alt text)</strong>
            <p className="muted">{current.alt || 'None'}</p>
          </div>
        </>}

        {uploads.rows.filter(item => item.frameId === current.id).map(renderUploadStatus)}
      </section>}
    </div>

    {previewFrame && createPortal(<ModalFrame
      title={`Preview ${previewFrame.label || 'Frame'}`}
      className="wide"
      onClose={() => setPreviewId(null)}
      foot={<>
        <button className="btn small" aria-disabled={previewIndex <= 0} onClick={() => { if (previewIndex > 0) setPreviewId(visibleFrames[previewIndex - 1].id); }}>Previous frame</button>
        <span className="muted grow" style={{ textAlign: 'center' }}>
          {previewIndex >= 0 ? `Frame ${previewIndex + 1} of ${visibleFrames.length}` : 'Recovery frame'}
        </span>
        <button className="btn small" aria-disabled={previewIndex < 0 || previewIndex >= visibleFrames.length - 1} onClick={() => { if (previewIndex >= 0 && previewIndex < visibleFrames.length - 1) setPreviewId(visibleFrames[previewIndex + 1].id); }}>Next frame</button>
        <button className="btn small" onClick={() => setPreviewId(null)}>Close</button>
      </>}
    >
      <div className="modal-body sb-preview">
        <p className="mono" style={{ margin: 0 }}>
          {previewShot ? `${previewShot.label} ${previewShot.title || 'Untitled'}` : 'Missing shot'}
          {' · '}
          {previewShot?.scene?.heading ?? previewShot?.saved?.heading ?? 'Source unavailable'}
          {previewShot?.flags.length ? ' · Needs review' : ''}
        </p>
        <div className="sb-preview-stage">
          {renderFrameMedia(previewFrame, 'full', { className: 'sb-preview-image' })}
        </div>
        <p className="sb-caption">{previewFrame.caption || 'No caption'}</p>
        {previewFrame.alt && <p className="muted" style={{ margin: 0 }}>Image description: {previewFrame.alt}</p>}
      </div>
    </ModalFrame>, document.body)}

    {canEdit && moveFrameRecord && createPortal(<ModalFrame title="Move frame to shot" onClose={() => setMoveTargetFrameId(null)}>
      <form className="modal-body sb-modal-form" onSubmit={event => { event.preventDefault(); if (moveDestinationShotId && canEdit && mayEdit(project)) confirmMove(); }}>
        <p style={{ margin: 0 }}>Choose the destination shot for frame <strong>{moveFrameRecord.label || moveFrameRecord.id.slice(0, 6)}</strong>.</p>
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend className="sr-only">Destination shot</legend>
          <div className="sb-shot-choices">
            {activeGroups.map(group => <label className="check" key={group.shot.id}>
              <input
                type="radio"
                name="destination-shot"
                value={group.shot.id}
                checked={moveDestinationShotId === group.shot.id}
                onChange={() => setMoveDestinationShotId(group.shot.id)}
              />
              <span>
                <strong className="mono">{group.shot.label}</strong> {group.shot.title || 'Untitled'}
                {' · '}{group.shot.scene?.heading ?? 'Source unavailable'} ({group.frames.length} {group.frames.length === 1 ? 'frame' : 'frames'})
              </span>
            </label>)}
          </div>
        </fieldset>
        <div className="row wrap">
          <button className="btn primary" aria-disabled={!moveDestinationShotId || (!canEdit || !mayEdit(project))}>Move frame</button>
          <button className="btn" type="button" onClick={() => setMoveTargetFrameId(null)}>Cancel</button>
        </div>
      </form>
    </ModalFrame>, document.body)}

    {pdfOpen && createPortal(<ModalFrame title="Export storyboard PDF" onClose={() => setPdfOpen(false)}>
      <form className="modal-body sb-modal-form" onSubmit={event => { event.preventDefault(); void runPdfExport(false, false); }}>
        <p role="status" style={{ margin: 0 }}>
          Ready to export {summary.shotCount} {summary.shotCount === 1 ? 'shot' : 'shots'} and {summary.frameCount} active {summary.frameCount === 1 ? 'frame' : 'frames'}
          {summary.emptyShotCount > 0 ? ` (${summary.emptyShotCount} empty ${summary.emptyShotCount === 1 ? 'shot' : 'shots'} included as labelled cells)` : ''}.
          {pdfIncludeRecovery && recovery.length > 0 ? ` Plus ${recovery.length} recovery ${recovery.length === 1 ? 'frame' : 'frames'}.` : ''}
          {pendingExportCount > 0 ? ` ${pendingExportCount} pending ${pendingExportCount === 1 ? 'upload' : 'uploads'}.` : ''}
        </p>
        <label>Frames per page
          <select value={pdfLayout} onChange={event => { setPdfLayout(Number(event.target.value) as StoryboardLayout); pdfSnapshotRef.current = null; }}>
            <option value={2}>2 frames per page</option>
            <option value={4}>4 frames per page</option>
            <option value={6}>6 frames per page</option>
          </select>
        </label>
        <label>Paper size
          <select value={pdfPaper} onChange={event => { setPdfPaper(event.target.value as 'A4' | 'Letter'); pdfSnapshotRef.current = null; }}>
            <option value="A4">A4 landscape</option>
            <option value="Letter">US Letter landscape</option>
          </select>
        </label>
        {recovery.length > 0 && <label className="check">
          <input type="checkbox" checked={pdfIncludeRecovery} onChange={event => { setPdfIncludeRecovery(event.target.checked); pdfSnapshotRef.current = null; }} />
          Include recovery items ({recovery.length})
        </label>}
        {pdfError && <p role="alert" style={{ margin: 0 }}>{pdfError}</p>}
        <div className="row wrap">
          {pdfMissingCount > 0 ? <>
            <button className="btn primary" type="button" aria-disabled={pdfBusy} aria-busy={pdfBusy} onClick={() => void runPdfExport(false, true)}>
              {pdfBusy ? 'Retrying…' : 'Retry'}
            </button>
            <button className="btn" type="button" aria-disabled={pdfBusy} aria-busy={pdfBusy} onClick={() => void runPdfExport(true, true)}>
              Export with placeholders
            </button>
          </> : <button className="btn primary" aria-disabled={pdfBusy} aria-busy={pdfBusy}>{pdfBusy ? 'Generating PDF…' : 'Download PDF'}</button>}
          <button className="btn" type="button" onClick={() => setPdfOpen(false)}>Cancel</button>
        </div>
      </form>
    </ModalFrame>, document.body)}
  </div>;
}
