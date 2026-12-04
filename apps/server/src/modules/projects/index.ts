import { allLines, lineText } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import type { ServerModule } from '../../core/modules/api.js';

export const module: ServerModule = {
  id: 'projects',
  register(api) {
    api.documentText.add({
      id: 'projects.text',
      kind: 'script',
      *lines(doc) {
        let index = 0;
        for (const line of allLines(ydocToScript(doc))) {
          yield { text: lineText(line), index: index++, lineId: line.id, type: line.type };
        }
      },
    });
  },
};
