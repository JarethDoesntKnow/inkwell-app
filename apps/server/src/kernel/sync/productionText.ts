import { productionLimits } from '@inkwell/shared/kernel';
import * as Y from 'yjs';

export function validateTextContribution(text: Y.Text, previous: ReadonlyMap<number, number>, limit: number) {
  if (text._map.size) throw new Error('Production text must contain plain text only.');
  let inserted = 0;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue;
    if (!(item.content instanceof Y.ContentString)) {
      throw new Error('Production text must contain plain text only.');
    }
    const end = item.id.clock + item.length;
    inserted += Math.max(0, end - Math.max(item.id.clock, previous.get(item.id.client) ?? 0));
  }
  if (inserted > limit || (inserted && text.length > productionLimits.hardStoredNote)) throw new Error('Production text exceeds maximum length per update.');
}
