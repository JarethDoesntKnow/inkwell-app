import { publicPathParams } from '@inkwell/shared/kernel';
import type { PublicPageSpec } from './api.js';

const pattern = /^\/(?:[\w.-]+|:[a-zA-Z]\w*)(?:\/(?:[\w.-]+|:[a-zA-Z]\w*))*$/;
const segments = (path: string) => path.slice(1).split('/');

export function checkPublicPaths(pages: readonly PublicPageSpec<any>[]) {
  const registered: string[][] = [];
  for (const page of pages) {
    const parts = segments(page.path);
    const params = parts.filter(part => part.startsWith(':'));
    if (!pattern.test(page.path) || new Set(params).size !== params.length) throw new Error(`${page.id}: invalid public path ${page.path}`);
    if (registered.some(other => other.length === parts.length && parts.every((part, i) => part === other[i] || part.startsWith(':') || other[i].startsWith(':')))) {
      throw new Error(`${page.id}: overlapping public path ${page.path}`);
    }
    registered.push(parts);
  }
}

export function matchPublicPage(pages: readonly PublicPageSpec<any>[], pathname: string) {
  for (const spec of pages) {
    const params = publicPathParams(spec.path, pathname);
    if (params) return { spec, params };
  }
}
