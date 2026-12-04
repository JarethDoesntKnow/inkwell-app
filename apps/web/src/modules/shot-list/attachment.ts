import { isUuid, limits, positionBetween, projectShots, readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';
import type { Doc } from 'yjs';

export function attachUpload(doc: Doc, input: { docId: string; shotId: string; id: string; assetId: string },
  canWrite: () => boolean, origin: unknown) {
  if (!canWrite()) throw new Error('Editing access changed. The uploaded image has not been attached.');
  if (!isUuid(input.assetId)) throw new Error('The uploaded image is unavailable.');
  const shot = projectShots(doc, input.docId, null).shots.find(shot => shot.id === input.shotId);
  if (!shot || shot.deleted || shot.incomplete) throw new Error('Restore the shot before attaching the uploaded image.');
  const previous = readRegisters(doc, input.docId, ['shotImageFields']).data.get('shotImageFields')?.get(input.id);
  if (previous?.get('exists') === true) {
    if (previous.get('shotId') !== input.shotId || previous.get('assetId') !== input.assetId) {
      throw new Error('This attachment has a newer image. Cancel this upload to keep it.');
    }
    return;
  }
  if (shot.images.length >= limits.images) throw new Error('This shot has reached its reference-image limit.');
  const position = positionBetween(shot.images.at(-1)?.position ?? null, null);
  writeFields(doc, input.docId, [
    ['shotImageFields', input.id, 'exists', true], ['shotImageFields', input.id, 'shotId', input.shotId],
    ['shotImageFields', input.id, 'assetId', input.assetId], ['shotImageFields', input.id, 'position', position],
  ], origin);
}
