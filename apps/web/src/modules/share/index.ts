import type { WebModule } from '../../core/modules/api.js';
export const module: WebModule = {
  id: 'share', requires: [],
  register(api) {
    api.publicPages.add({
      id: 'share.page',
      path: '/share/:token',
      parseParams({ token }) {
        if (!/^[\w-]+$/.test(token)) throw new Error('Invalid share token');
        return { token };
      },
      load: () => import('./SharedPage.js'),
    });
    api.modals.add({ id: 'share.links', alias: 'sharelinks', version: 1, parse(raw: unknown) {
      const value = raw as { resource?: { kind?: unknown; docId?: unknown; resourceId?: unknown; title?: unknown; disclosure?: unknown } };
      const r = value?.resource;
      if (!r || typeof r.kind !== 'string' || typeof r.title !== 'string' || (r.docId !== undefined && typeof r.docId !== 'string') || (r.resourceId !== undefined && typeof r.resourceId !== 'string')) throw new Error('Invalid share resource');
      return { resource: { kind: r.kind, title: r.title, disclosure: typeof r.disclosure === 'string' ? r.disclosure : undefined, docId: r.docId as string | undefined, resourceId: r.resourceId as string | undefined } };
    }, load: () => import('./ModalEntry.js') }); api.modules.add({ id: 'share', label: 'Share' }); },
};
