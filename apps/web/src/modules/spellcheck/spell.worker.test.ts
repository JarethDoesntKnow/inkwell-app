import { afterEach, expect, test, vi } from 'vitest';

async function worker(dictionaries: Record<string, string>) {
  vi.resetModules();
  const scope = { onmessage: null as null | ((event: { data: unknown }) => Promise<void>), postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const [, lang, extension] = /\/dict\/(\w+)\.(aff|dic)$/.exec(url)!;
    if (!dictionaries[lang]) return new Response('', { status: 404 });
    return new Response(extension === 'aff' ? 'SET UTF-8\n' : `1\n${dictionaries[lang]}\n`);
  }));
  await import('./spell.worker.js');
  return async (data: unknown) => {
    await scope.onmessage!({ data });
    return scope.postMessage.mock.lastCall?.[0];
  };
}

afterEach(() => vi.unstubAllGlobals());

test('loads dictionaries and changes language for a check', async () => {
  const send = await worker({ en: 'hello', fr: 'bonjour' });
  expect(await send({ type: 'init', lang: 'en' })).toEqual({ type: 'ready', ok: true });
  expect(await send({ type: 'check', id: 1, words: ['hello', 'bonjour'], lang: 'en' })).toMatchObject({ id: 1, bad: ['bonjour'] });
  expect(await send({ type: 'check', id: 2, words: ['hello', 'bonjour'], lang: 'fr' })).toMatchObject({ id: 2, bad: ['hello'] });
});

test('a missing dictionary reports failure without flagging every word', async () => {
  const send = await worker({});
  expect(await send({ type: 'init', lang: 'en' })).toEqual({ type: 'ready', ok: false });
  expect(await send({ type: 'check', id: 1, words: ['hello'] })).toMatchObject({ id: 1, bad: [] });
  expect(await send({ type: 'suggest', id: 2, word: 'hello' })).toMatchObject({ id: 2, list: [] });
});

test('personal words survive a language switch and invalidate cached misses', async () => {
  const send = await worker({ en: 'hello', fr: 'bonjour' });
  await send({ type: 'init', lang: 'en', dictionary: ['tatooine'] });
  const check = (lang: string) => send({ type: 'check', id: 1, words: ['Tatooine', 'Dagobah'], lang });
  expect(await check('en')).toMatchObject({ bad: ['Dagobah'] });
  await send({ type: 'add', word: 'Dagobah' });
  expect(await check('en')).toMatchObject({ bad: [] });
  expect(await check('fr')).toMatchObject({ bad: [] });
});
