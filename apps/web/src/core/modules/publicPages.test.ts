import { expect, it } from 'vitest';
import { createWebModules } from './registry.js';
import { matchPublicPage } from './publicPaths.js';
import { parseSharedBreakdown } from '../../modules/breakdown/sharedData.js';

const page = {
  id: 'fixture.page',
  path: '/share/:token',
  parseParams: ({ token }: Readonly<Record<string, string>>) => ({ token }),
  load: async () => ({ default: () => null }),
};

it('matches the whole public path with a single token segment', () => {
  const pages = createWebModules([{ id: 'fixture', register: api => api.publicPages.add(page) }]).publicPages.list();
  for (const path of ['/share/one', '/share/one/', '/share//one///', '//share/one']) {
    const match = matchPublicPage(pages, path);
    expect(match?.spec.parseParams(match.params)).toEqual({ token: 'one' });
  }
  for (const path of ['/share', '/share/', '/share/one/two']) {
    expect(matchPublicPage(pages, path)).toBeUndefined();
  }
});

it.each(['/share/help', '/:group/:id', '/share/*'])('rejects overlapping or unsupported route %s', path => {
  expect(() => createWebModules([{
    id: 'fixture',
    register(api) {
      api.publicPages.add(page);
      api.publicPages.add({ ...page, id: 'fixture.other', path });
    },
  }])).toThrow(/overlapping public path|invalid public path/);
});

it('validates the public sheets payload before handing it to the renderer', () => {
  const sheets = { title: 'Script', categories: [], scenes: [] };
  expect(parseSharedBreakdown(sheets)).toEqual(sheets);
  expect(() => parseSharedBreakdown({ ...sheets, scenes: [{ heading: {} }] })).toThrow('Invalid breakdown sheets');
});
