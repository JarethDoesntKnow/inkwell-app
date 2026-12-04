import type { Plugin } from 'vite';

const commonChunks = /\/modules\/(?:shooting-schedule|shot-list|storyboard)\/(?:Panel|Sidebar|View)\.[jt]sx$/;

export function prefetchWorkspace(): Plugin {
  return {
    name: 'inkwell:prefetch-workspace',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_, { bundle }) {
        const hints = Object.values(bundle ?? {}).flatMap(entry =>
          entry.type === 'chunk' && Object.keys(entry.modules).some(id => commonChunks.test(id))
            ? ['/' + entry.fileName] : []);
        return hints.map(href => ({
          tag: 'meta', attrs: { name: 'workspace-prefetch', content: href }, injectTo: 'head',
        }));
      },
    },
  };
}
