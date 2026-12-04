import { ydocMarkdown } from '@inkwell/shared/modules/notes';
import type { ServerModule } from '../../core/modules/api.js';

export const module: ServerModule = {
  id: 'notes',
  register(api) {
    api.documentText.add({
      id: 'notes.text',
      kind: 'notes',
      *lines(doc) {
        let index = 0;
        for (const text of ydocMarkdown(doc).split('\n')) yield { text, index: index++ };
      },
    });
  },
};
