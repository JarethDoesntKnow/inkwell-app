import { isUuid } from '@inkwell/shared/modules/shot-list';
import type { PublicStoryboard } from '@inkwell/shared/modules/storyboard';
import { FrameImage } from './FrameImage.js';
import './storyboard.css';

export function parseData(raw: unknown): PublicStoryboard {
  const data = raw as PublicStoryboard | null;
  if (!data || typeof data.title !== 'string' || !Number.isFinite(data.shotCount) || !Number.isFinite(data.frameCount) ||
      !Number.isFinite(data.blankFrameCount) || !Number.isFinite(data.imageFrameCount) ||
      !Number.isFinite(data.emptyShotCount) || !Number.isFinite(data.needsReviewShotCount) ||
      !Array.isArray(data.groups) || data.groups.length > 10_000) {
    throw new Error('Invalid storyboard');
  }
  for (const group of data.groups) {
    if (!group || typeof group.sceneNumber !== 'string' || typeof group.sceneHeading !== 'string' ||
        typeof group.shotLabel !== 'string' || typeof group.shotTitle !== 'string' || typeof group.needsReview !== 'boolean' ||
        !Array.isArray(group.frames) || group.frames.length > 10_000) {
      throw new Error('Invalid storyboard');
    }
    for (const frame of group.frames) {
      if (!frame || !Number.isFinite(frame.ordinal) || typeof frame.caption !== 'string' || typeof frame.alt !== 'string' ||
          (frame.assetId !== null && !isUuid(frame.assetId))) {
        throw new Error('Invalid storyboard');
      }
    }
  }
  return data;
}

export default function Shared({ data }: { data: PublicStoryboard }) {
  const token = location.pathname.split('/').at(-1) ?? '';
  return <section className="sb-shared">
    <h2>{data.title}</h2>
    <p className="muted">
      {data.shotCount} {data.shotCount === 1 ? 'shot' : 'shots'} · {data.frameCount} {data.frameCount === 1 ? 'frame' : 'frames'}
      {data.blankFrameCount > 0 ? ` · ${data.blankFrameCount} blank` : ''}
      {data.emptyShotCount > 0 ? ` · ${data.emptyShotCount} empty ${data.emptyShotCount === 1 ? 'shot' : 'shots'}` : ''}
    </p>
    {data.groups.length === 0 && <p>This script has no active shots.</p>}
    {data.groups.map((group, groupIndex) => <section key={group.shotLabel + ':' + groupIndex} className="sb-shared-group">
      <h3>{group.shotLabel} {group.shotTitle || 'Untitled'}</h3>
      <p className="mono">{group.sceneHeading}</p>
      {group.needsReview && <p className="sb-badge">Needs review</p>}
      {group.frames.length === 0
        ? <p className="sb-empty-shot">Empty shot — no frames</p>
        : <div className="sb-shared-grid">
            {group.frames.map((frame, frameIndex) => <figure key={frame.ordinal + ':' + frameIndex} className="card sb-shared-frame">
              <div className="sb-card-head">
                <h4 className="mono">{group.shotLabel}.{frame.ordinal}</h4>
              </div>
              <div className="sb-frame-media">
                {frame.assetId
                  ? <FrameImage src={'/api/public/share/' + encodeURIComponent(token) + '/media/' + encodeURIComponent(frame.assetId) + '?variant=full'} alt={frame.alt} />
                  : <div className="sb-blank">Blank frame</div>}
              </div>
              <figcaption className="sb-caption">{frame.caption || 'No caption'}</figcaption>
            </figure>)}
          </div>}
    </section>)}
  </section>;
}
