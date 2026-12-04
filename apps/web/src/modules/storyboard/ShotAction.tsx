import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { parseKey } from '@inkwell/shared/modules/shot-list';
import { PaneContext, usePaneLabel } from '../../lib/pane.js';
import { useStore } from '../../lib/store.js';
import { useStoryboard } from './data.js';
import { useFrameUploads } from './media.js';
import { openStoryboard } from './navigation.js';

function resolveShotId(pane: { tab: { payload?: unknown } } | null, element: HTMLElement | null): string | undefined {
  const fromDom = element?.closest<HTMLElement>('[data-shot-id]')?.dataset.shotId;
  if (fromDom) return fromDom;
  const payload = pane?.tab.payload as { shotId?: string; nodeId?: string } | undefined;
  if (typeof payload?.shotId === 'string' && payload.shotId) return payload.shotId;
  const nodeId = payload?.nodeId;
  if (typeof nodeId === 'string' && nodeId.startsWith('shot:')) {
    const parts = parseKey(nodeId.slice('shot:'.length), 2);
    if (parts) return parts[1];
  }
  return undefined;
}

export default function ShotStoryboardButton({ docId }: { docId: string }) {
  const pane = useContext(PaneContext);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return <button ref={buttonRef} className="btn small" onClick={() => {
    const shotId = resolveShotId(pane, buttonRef.current);
    openStoryboard(docId, shotId);
  }}>Storyboard</button>;
}

export function ShotEntityFrames({ docId }: { docId: string }) {
  const pane = useContext(PaneContext);
  const paneLabel = usePaneLabel();
  const projectId = useStore(state => state.projectId);
  const containerRef = useRef<HTMLElement>(null);
  const [domShotId, setDomShotId] = useState<string | undefined>();
  useLayoutEffect(() => {
    setDomShotId(resolveShotId(pane, containerRef.current));
  }, [pane]);
  const shotId = resolveShotId(pane, containerRef.current) ?? domShotId;
  const uploads = useFrameUploads(projectId ?? '', docId, null);
  const { projection } = useStoryboard(projectId, docId);
  const frames = shotId ? (projection?.active.filter(frame => frame.shotId === shotId) ?? []) : [];

  return <section ref={containerRef} className="sb-entity-frames" aria-label={paneLabel('Storyboard frames')}>
    <h2>Storyboard frames ({frames.length})</h2>
    {frames.length === 0
      ? <p className="muted">No active storyboard frames for this shot.{' '}
          <button className="btn small" onClick={() => openStoryboard(docId, shotId)}>Open storyboard</button>
        </p>
      : <ul className="sb-entity-list">
          {frames.map(frame => {
            const pending = uploads.forFrame(frame.id);
            return <li key={frame.id}>
              <button className="btn small" onClick={() => openStoryboard(docId, shotId, frame.id)}>
                <span className="mono">{frame.label}</span>{' '}
                {frame.caption.trim().slice(0, 80) || (pending ? '' : frame.assetId ? 'Image frame' : 'Blank frame')}
                {pending && <span className="sb-badge">{pending.label}</span>}
              </button>
            </li>;
          })}
        </ul>}
  </section>;
}
