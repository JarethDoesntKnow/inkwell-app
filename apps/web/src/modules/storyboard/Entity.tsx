import { usePaneLabel } from '../../lib/pane.js';
import { parseKey } from '@inkwell/shared/modules/shot-list';
import type { EntityContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { useStoryboard } from './data.js';
import { FrameImage, UploadPreview } from './FrameImage.js';
import { mediaUrl, useFrameUploads } from './media.js';
import { openShotFromStoryboard, openStoryboard } from './navigation.js';
import './storyboard.css';

export default function FrameEntity({ node, links, showGraph }: EntityContext) {
  const paneLabel = usePaneLabel();
  const projectId = useStore(state => state.projectId);
  const parts = node.recordId && parseKey(node.recordId, 2);
  const docId = parts?.[0] ?? '';
  const frameId = parts?.[1] ?? '';
  const uploads = useFrameUploads(projectId ?? '', docId, null);
  const pending = uploads.forFrame(frameId);
  const { projection } = useStoryboard(parts ? projectId : null, docId);
  const frame = projection?.frames.find(item => item.id === frameId);

  return <div className="panel entity-page"><div className="view-body"><div className="entity-inner">
    <header>
      <h1 className="grow">{frame ? `${frame.label || 'Frame'} ${frame.caption.trim().slice(0, 48) || (pending?.label ?? (frame.assetId ? 'Image frame' : 'Blank frame'))}` : node.label}</h1>
      {parts && <button className="btn small" onClick={() => openStoryboard(docId, frame?.shotId, frameId)}>Open in storyboard</button>}
      {parts && frame?.shotId && <button className="btn small" onClick={() => openShotFromStoryboard(docId, frame.shotId)}>Open shot inspector</button>}
      {showGraph}
    </header>
    {node.description && <p className="muted">{node.description}</p>}
    {frame && <section className="sb-entity-card" aria-label={paneLabel('Frame details')}>
      {pending
        ? <><UploadPreview file={pending.file} className="sb-entity-image" /><span className="sb-badge">{pending.label}</span></>
        : frame.assetId && projectId
        ? <FrameImage src={mediaUrl(projectId, frame.assetId, 'full')} alt={frame.alt} className="sb-entity-image" />
        : <div className="sb-blank">Blank frame</div>}
      <p className="sb-caption">{frame.caption || 'No caption'}</p>
      {frame.alt && <p className="muted">Image description: {frame.alt}</p>}
      {frame.deleted && <p>Deleted frame (in Recovery)</p>}
    </section>}
    {links}
  </div></div></div>;
}
