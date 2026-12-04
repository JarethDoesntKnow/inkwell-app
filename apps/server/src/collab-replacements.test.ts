import { expect, test } from 'vitest';
import { advanceDocumentGeneration, generationFor, replacedDocsSince } from './collab.js';

test('replacedDocsSince tracks per-script generations and handles unknown or unscoped generations safely', () => {
  const name = 'project:test-replacements-' + crypto.randomUUID();
  expect(generationFor(name)).toBe('0');
  expect(replacedDocsSince(name, '0')).toEqual([]);

  const g1 = advanceDocumentGeneration(name, 'script-a');
  expect(generationFor(name)).toBe(g1);
  expect(replacedDocsSince(name, '0')).toEqual(['script-a']);
  expect(replacedDocsSince(name, g1)).toEqual([]);
  expect(replacedDocsSince(name, 'forged-generation')).toBeNull();

  const g2 = advanceDocumentGeneration(name, 'script-c');
  expect(replacedDocsSince(name, '0')).toEqual(['script-a', 'script-c']);
  expect(replacedDocsSince(name, g1)).toEqual(['script-c']);
  expect(replacedDocsSince(name, g2)).toEqual([]);

  // An unscoped replacement invalidates selective replay for any earlier generation.
  const g3 = advanceDocumentGeneration(name);
  expect(replacedDocsSince(name, '0')).toBeNull();
  expect(replacedDocsSince(name, g1)).toBeNull();
  expect(replacedDocsSince(name, g2)).toBeNull();
  expect(replacedDocsSince(name, g3)).toEqual([]);
});
