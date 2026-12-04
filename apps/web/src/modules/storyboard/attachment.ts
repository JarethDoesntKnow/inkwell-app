import type { Doc } from 'yjs';
import { isUuid } from '@inkwell/shared/modules/shot-list';
import { projectStoryboard, setFrameAsset } from '@inkwell/shared/modules/storyboard';

export type FrameUploadOutcome =
  | { status: 'applied' }
  | { status: 'conflict'; currentAssetId: string | null; uploadedAssetId: string };

export function applyFrameUpload(
  doc: Doc,
  input: {
    docId: string;
    frameId: string;
    assetId: string;
    expectedAssetId: string | null;
    assetOperation?: string;
    force?: boolean;
    chosenAt?: number;
  },
  canWrite: () => boolean,
  origin: unknown,
): FrameUploadOutcome {
  if (!canWrite()) throw new Error('Editing access changed. The uploaded image has not been attached.');
  if (!isUuid(input.assetId)) throw new Error('The uploaded image is unavailable.');
  const projection = projectStoryboard(doc, input.docId, null);
  const frame = projection.frames.find(item => item.id === input.frameId);
  if (!frame || frame.deleted || frame.incomplete) {
    throw new Error('Restore the frame before attaching the uploaded image.');
  }
  if (frame.ownerStatus === 'deleted-shot') {
    throw new Error('Restore the shot before attaching the uploaded image.');
  }
  if (frame.assetId === input.assetId) return { status: 'applied' };
  if (!input.force && (frame.assetId !== input.expectedAssetId ||
    (input.assetOperation !== undefined && frame.assetOperation !== input.assetOperation))) {
    return { status: 'conflict', currentAssetId: frame.assetId, uploadedAssetId: input.assetId };
  }
  setFrameAsset(doc, input.docId, input.frameId, input.assetId, origin, input.force ? undefined : frame.assetOperation, input.chosenAt);
  return { status: 'applied' };
}
