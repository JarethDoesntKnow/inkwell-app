import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { wikiLinkPattern } from './wikiLinks.js';
import type { Target } from './targets.js';

export function renderNotesPreview(md: string, targets: readonly Target[]) {
  const withLinks = md.replace(wikiLinkPattern(), (_m, inner: string) => {
    const [name, alias] = inner.split('|').map((x) => x.trim());
    const t = targets.find((x) => x.label.toLowerCase() === name.toLowerCase());
    return `<a class="wikilink${t ? '' : ' missing'}" data-target="${encodeURIComponent(name)}" href="#">${(alias || name).replace(/</g, '&lt;')}</a>`;
  });
  // notes are shared documents: never let stored HTML run script in the app origin
  return DOMPurify.sanitize(marked.parse(withLinks, { async: false }) as string, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'], ALLOW_DATA_ATTR: true });
}
