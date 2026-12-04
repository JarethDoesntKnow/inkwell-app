import type { MoodTarget } from '@inkwell/shared/modules/moodboards';
import { useStore } from '../../lib/store.js';
import { openView } from '../../core/modules/navigation.js';

export type MoodPayload = {
  boardId?: string;
  cardId?: string;
  historyDocId?: string;
  action?: 'new' | 'addImages' | 'linkEntity';
  target?: MoodTarget;
};

export function openMood(payload: MoodPayload = {}) {
  openView({ kind: 'moodboards.board', payload: {
    ...payload, historyDocId: payload.historyDocId ?? useStore.getState().activeDocId ?? undefined,
  } });
}
