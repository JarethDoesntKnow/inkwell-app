import { expect, test } from 'vitest';
import { evaluateUploadGeneration } from '../src/kernel/sync/connections.js';

test('queued uploads retain their original script across project generations', async () => {
  const item = { projectId: 'project', docId: 'a', generation: '0' };
  const check = async (projectId: string, since: string) => {
    expect(projectId).toBe(item.projectId);
    expect(since).toBe(item.generation);
    return { ok: true as const, replacedDocs: ['a'] };
  };
  await expect(evaluateUploadGeneration(item, '0', check)).resolves.toBe('proceed');
  await expect(evaluateUploadGeneration(item, '1', check)).resolves.toBe('drop');
  await expect(evaluateUploadGeneration({ ...item, docId: 'b' }, '1', check)).resolves.toBe('advance');
  await expect(evaluateUploadGeneration(item, '1', async () => ({ ok: true, replacedDocs: null }))).resolves.toBe('drop');
  await expect(evaluateUploadGeneration(item, '1', async () => ({ ok: false }))).resolves.toBe('retry');
  await expect(evaluateUploadGeneration({ ...item, generation: undefined }, '1', check)).resolves.toBe('drop');
});
