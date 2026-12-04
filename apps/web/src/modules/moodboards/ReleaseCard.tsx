import { isMoodSource, type MoodViewCard } from '@inkwell/shared/modules/moodboards';
import { MoodImage } from './Image.js';

export function ReleaseCard({ card, imageUrl }: { card: MoodViewCard; imageUrl: (id: string) => string }) {
  if (card.kind === 'section') return <section className="mb-section">
    <h2>{card.title || 'Section'}</h2>
    {card.caption && <p className="mb-note">{card.caption}</p>}
  </section>;
  return <figure className="mb-card">
    <div className="mb-media"><MoodImage
      src={card.availability === 'available' && card.assetId ? imageUrl(card.assetId) : undefined}
      alt={card.decorative ? '' : card.alt} crop={card.crop} /></div>
    <figcaption>
      {card.title && <strong>{card.title}</strong>}
      {card.caption && <p className="mb-note">{card.caption}</p>}
      {card.attribution && <p>{card.attribution}</p>}
      {card.sourceUrl && isMoodSource(card.sourceUrl) && <a href={card.sourceUrl} rel="noopener noreferrer">Image source</a>}
    </figcaption>
  </figure>;
}
