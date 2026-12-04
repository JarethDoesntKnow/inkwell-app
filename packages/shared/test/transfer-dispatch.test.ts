import { expect, test } from 'vitest';
import { exportText, importFile } from '@inkwell/shared/modules/transfer';
import { mkLine, seqIds, type ScriptDoc } from '@inkwell/shared/kernel';

const doc: ScriptDoc = {
  meta: { template: 'feature' },
  blocks: [mkLine('scene', 'INT. ROOM - DAY', 'scene'), mkLine('action', 'A warm light.', 'action')],
};

test.each(['json', 'fdx', 'rtf', 'fountain'] as const)('transfer dispatch sniffs %s like its named importer', format => {
  const wire = new TextEncoder().encode('\uFEFF' + exportText(doc, format));
  expect(importFile('upload.UNKNOWN', wire, { genId: seqIds('fixture') }))
    .toEqual(importFile(`upload.${format.toUpperCase()}`, wire, { genId: seqIds('fixture') }));
});
