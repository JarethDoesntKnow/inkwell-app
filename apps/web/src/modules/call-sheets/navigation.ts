import { openView } from '../../core/modules/navigation.js';

export type SheetPayload = { sheetId?: string; releaseId?: string };
export const openSheet = (sheetId?: string) => openView({ kind: 'callsheets.sheet', payload: { sheetId } });
export const openRelease = (sheetId: string, releaseId: string) => openView({ kind: 'callsheets.release', payload: { sheetId, releaseId } });
