import type { Doc } from 'yjs';
import {
  own, plainObject, productionId, productionLimits, productionTextRoot, readOperationMaps, readProductionTextRoot,
} from '@inkwell/shared/kernel';
import { isPlacement, isSnapshot, type Placement } from '@inkwell/shared/modules/shooting-schedule';

export type MoodTarget = { kind: 'scene'; docId: string; sceneId: string } |
  { kind: 'character' | 'location'; id: string };
export type MoodCrop = { x: number; y: number; w: number; h: number };

const boundedText = (limit: number) => (value: unknown) => typeof value === 'string' && value.length <= limit;
const boolean = (value: unknown) => typeof value === 'boolean';
const short = boundedText(productionLimits.shortText);
const nullable = (test: (value: unknown) => boolean) => (value: unknown) => value === null || test(value);

export function isMoodTarget(value: unknown): value is MoodTarget {
  if (!plainObject(value)) return false;
  const kind = own(value, 'kind');
  return kind === 'scene'
    ? Object.keys(value).length === 3 && productionId(own(value, 'docId')) && productionId(own(value, 'sceneId'))
    : (kind === 'character' || kind === 'location') && Object.keys(value).length === 2 && productionId(own(value, 'id'));
}

export function isMoodCrop(value: unknown): value is MoodCrop {
  if (!plainObject(value) || Object.keys(value).length !== 4) return false;
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map(key => own(value, key));
  return [x, y, w, h].every(part => typeof part === 'number' && part >= 0 && part <= 1) &&
    (w as number) > 0 && (h as number) > 0 && (x as number) + (w as number) <= 1 && (y as number) + (h as number) <= 1;
}

export function isMoodSource(value: unknown): value is string {
  if (typeof value !== 'string' || !short(value)) return false;
  if (value === '') return true;
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && !/[\u0000-\u0020\u007f]/u.test(value) &&
      !url.username && !url.password;
  } catch { return false; }
}

export const moodSchema = {
  mbBoards: { exists: boolean, name: boundedText(productionLimits.name),
    placement: (value: unknown) => isPlacement(value) && value.parentId === null },
  mbCards: { exists: boolean, boardId: productionId, kind: (value: unknown) => value === 'image' || value === 'section',
    placement: (value: unknown) => isPlacement(value) && value.parentId !== null,
    title: boundedText(productionLimits.heading), assetId: nullable(productionId), alt: short, decorative: boolean,
    attribution: short, sourceUrl: isMoodSource, crop: nullable(isMoodCrop) },
  mbLinks: { exists: boolean, boardId: productionId, target: isMoodTarget, labelSnapshot: short, review: nullable(isSnapshot) },
};
export type MoodMap = keyof typeof moodSchema;
export type MoodPlacement = Placement;
export const moodMaps = Object.keys(moodSchema) as MoodMap[];
export const maxBoardCards = 2000;
export const readMoodRegisters = (doc: Doc) => readOperationMaps(doc, moodSchema);
export const moodText = (id: string, field: 'description' | 'caption') => productionTextRoot('moodboards', id, field);
export function parseMoodText(root: string) {
  const parts = readProductionTextRoot(root);
  if (parts?.[0] === 'moodboards' && (parts[2] === 'description' || parts[2] === 'caption')) {
    return { id: parts[1], field: parts[2] } as const;
  }
  return null;
}
