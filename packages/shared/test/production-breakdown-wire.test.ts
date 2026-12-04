import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { importFile, writeFdx } from '@inkwell/shared/modules/transfer';
import { mkLine, type ScriptDoc } from '@inkwell/shared/kernel';
import { writeJson } from '@inkwell/shared/modules/transfer';
import { extractCarried } from '@inkwell/shared/kernel';
import { collectPortable, extractPortable, restorePortable, type PortableCodec } from '../src/extensions/portable.js';
import { createRegistry } from '../src/extensions/registry.js';

test('legacy production-only JSON and FDX both retain the same sheet note', () => {
  const legacy = { version: 1, scenes: [{ scene: 0, notes: 'Rain machine & water' }] };
  const json = '{"meta":{"template":"feature","production":' + JSON.stringify(legacy)
    + '},"blocks":[{"kind":"line","type":"scene","id":"scene","runs":[{"text":"EXT. LOT - DAY"}]}]}';
  const fdx = '<?xml version="1.0"?><FinalDraft><Content><Paragraph Type="Scene Heading"><Text>EXT. LOT - DAY</Text></Paragraph></Content>'
    + '<InkwellProduction>' + JSON.stringify(legacy).replaceAll('&', '&amp;') + '</InkwellProduction></FinalDraft>';
  for (const [name, wire] of [['script.json', json], ['script.fdx', fdx]]) {
    const script = importFile(name, new TextEncoder().encode(wire));
    expect(extractCarried(script)['breakdown.production']).toMatchObject({ version: 1, value: legacy });
    expect(script.meta).not.toHaveProperty('production');
  }
});

test('both wire formats carry an unavailable contributor through restore and collection', () => {
  const codecs = createRegistry<PortableCodec>();
  codecs.seal();
  const modules = { 'optional.example': { version: 2, value: { note: 'Keep <this> & this' } } };
  const script: ScriptDoc = {
    meta: { template: 'feature', extensions: { version: 1, modules } },
    blocks: [mkLine('scene', 'INT. ROOM - DAY', 'scene')],
  };
  for (const [name, wire] of [['script.fdx', writeFdx(script)], ['script.json', writeJson(script)]]) {
    const project = new Y.Doc();
    try {
      const imported = importFile(name, new TextEncoder().encode(wire));
      const ctx = { project, docId: 'script', script: imported };
      restorePortable(codecs, ctx, extractPortable(codecs, imported));
      expect(collectPortable(codecs, ctx).meta.extensions).toEqual({ version: 1, modules });
    } finally {
      project.destroy();
    }
  }
});
