import { csvCell } from '@inkwell/shared/kernel';
import type { MoodBoard } from './projection.js';
import type { MoodCrop } from './schema.js';

export type MoodViewCard = {
  id: string; parentId: string | null; kind: 'image' | 'section'; title: string; caption: string;
  assetId: string | null; alt: string; decorative: boolean; attribution: string; sourceUrl: string;
  crop: MoodCrop | null; availability: 'available' | 'missing' | 'unattached' | 'section';
};
export type MoodView = { name: string; cards: MoodViewCard[]; targets: string[] };

export function moodView(board: MoodBoard, available: (assetId: string) => boolean,
  selected?: ReadonlySet<string>, targets = false): MoodView {
  const cards = board.cards.filter(card => card.kind && (!selected || selected.has(card.id)));
  const included = new Set(cards.map(card => card.id));
  return {
    name: board.name,
    targets: targets ? board.links.map(link => link.label).filter(Boolean) : [],
    cards: cards.map(card => ({
      id: card.id,
      parentId: !card.recovery && card.placement?.parentId && included.has(card.placement.parentId) ? card.placement.parentId : null,
      kind: card.kind!, title: card.title, caption: card.caption, assetId: card.assetId,
      alt: card.alt, decorative: card.decorative, attribution: card.attribution, sourceUrl: card.sourceUrl, crop: card.crop,
      availability: card.kind === 'section' ? 'section' : !card.assetId ? 'unattached' : available(card.assetId) ? 'available' : 'missing',
    })),
  };
}

export function moodCsv(view: MoodView) {
  const rows: (string | number | null)[][] = [
    ['Order', 'Card ID', 'Section ID', 'Kind', 'Title', 'Caption', 'Alt text', 'Decorative', 'Attribution', 'Source URL', 'Asset ID', 'Availability'],
  ];
  view.cards.forEach((card, index) => rows.push([index + 1, card.id, card.parentId, card.kind, card.title, card.caption,
    card.alt, String(card.decorative), card.attribution, card.sourceUrl, card.assetId, card.availability]));
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
