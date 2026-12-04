import type { Doc } from 'yjs';
import { ydocMarkdown } from '@inkwell/shared/modules/notes';
import { withoutWikiLinkSyntax } from './wikiLinks.js';

export async function serializeNotes(ydoc: Doc, format: string, title: string): Promise<string> {
  const md = ydocMarkdown(ydoc);
  if (format === 'md') return md;
  const { marked } = await import('marked');
  const DOMPurify = (await import('dompurify')).default;
  const html = DOMPurify.sanitize(await marked.parse(withoutWikiLinkSyntax(md)));
  if (format === 'html') return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:46em;margin:2em auto;padding:0 1em}</style></head><body>\n${html}\n</body></html>\n`;
  const el = document.createElement('div');
  el.innerHTML = html.replace(/<\/(p|h[1-6]|li|blockquote|pre)>/g, '</$1>\n').replace(/<br\s*\/?>/g, '\n');
  return (el.textContent || '').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
