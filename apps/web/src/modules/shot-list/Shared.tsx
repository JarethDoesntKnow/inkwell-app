import { isUuid, type publicShots } from '@inkwell/shared/modules/shot-list';
import { ReferenceImage } from './View.js';

type Data = ReturnType<typeof publicShots>;
export function parseData(raw: unknown): Data {
  const data = raw as Data | null;
  if (!data || typeof data.title !== 'string' || !Number.isFinite(data.minutes) || !Number.isFinite(data.unknown) ||
      !Array.isArray(data.shots) || data.shots.length > 10_000) throw new Error('Invalid shot list');
  const fields = ['title', 'sceneNumber', 'sceneHeading', 'label', 'size', 'angle', 'movement', 'notes'] as const;
  for (const shot of data.shots) {
    if (!shot || fields.some(key => typeof shot[key] !== 'string') || typeof shot.needsReview !== 'boolean' ||
        (shot.estimatedMinutes !== null && !Number.isFinite(shot.estimatedMinutes)) ||
        (shot.lensMm !== null && !Number.isFinite(shot.lensMm)) ||
        !Array.isArray(shot.equipment) || shot.equipment.length !== 4 || !shot.equipment.every(item => typeof item === 'string') ||
        !Array.isArray(shot.images) || shot.images.length > 20 ||
        !shot.images.every(image => image && isUuid(image.assetId) && typeof image.alt === 'string')) throw new Error('Invalid shot list');
  }
  return data;
}

export default function Shared({ data }: { data: Data }) {
  const token = location.pathname.split('/').at(-1) ?? '';
  return <section>
    <h2>{data.title}</h2>
    <p>{data.shots.length} {data.shots.length === 1 ? 'shot' : 'shots'} · {data.minutes} min · {data.unknown} unestimated</p>
    {data.shots.length === 0 && <p>This script has no active shots.</p>}
    {data.shots.map(shot => <article key={shot.label} className="card">
      <h3>{shot.label} {shot.title || 'Untitled'}</h3>
      <p className="mono">{shot.sceneHeading}</p>
      <p>{shot.size} · {shot.angle} · {shot.movement} · {shot.estimatedMinutes === null ? 'Time unknown' : shot.estimatedMinutes + ' min'}</p>
      {shot.lensMm !== null && <p>Lens {shot.lensMm} mm</p>}
      {shot.needsReview && <p>Needs review</p>}
      {shot.equipment.some(Boolean) && <p>{shot.equipment.filter(Boolean).join(', ')}</p>}
      {shot.notes && <p className="shot-notes">{shot.notes}</p>}
      {shot.images.map((image, index) => <ReferenceImage key={index}
        src={'/api/public/share/' + token + '/media/' + image.assetId + '?variant=thumb'} alt={image.alt} />)}
    </article>)}
  </section>;
}
