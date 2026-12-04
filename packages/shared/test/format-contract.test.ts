import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { expect, test } from 'vitest';
import { paginate } from '@inkwell/shared/modules/pagination';
import { parseJson, writeJson } from '@inkwell/shared/modules/transfer';
import { resolveFormat } from '@inkwell/shared/modules/formatting';

test('persisted custom formats keep their geometry and text casing', () => {
  const doc = parseJson(JSON.stringify({
    version: 1,
    meta: {
      template: 'feature',
      customTypes: [{ id: 'beat', label: 'Beat', marginLeft: 2, width: 3, spaceBefore: 1, uppercase: true }],
      formatOverrides: { action: { width: 4 } },
    },
    blocks: [{ kind: 'line', id: 'beat1', type: 'beat', runs: [{ text: 'A quiet beat.' }] }],
  }));
  expect(parseJson(writeJson(doc))).toEqual(doc);
  const format = resolveFormat(doc.meta);
  expect(format.elements.beat).toMatchObject({ marginLeft: 2, width: 3, uppercase: true });
  expect(format.elements.action.width).toBe(4);
  expect(JSON.stringify(paginate(doc))).toContain('A QUIET BEAT.');
});

test('the persisted format contract has no runtime imports', () => {
  const contracts = new URL('../src/kernel/document/format.ts', import.meta.url);
  const model = new URL('../src/model.ts', import.meta.url);
  const modelSource = readFileSync(model, 'utf8');
  const source = readFileSync(contracts, 'utf8');
  expect(modelSource).toContain("import type { ElementFormat } from './kernel/document/format.js'");
  const output = transformSync(source, { loader: 'ts', format: 'esm', tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } } });
  expect(output.code.trim()).toBe('');
});
