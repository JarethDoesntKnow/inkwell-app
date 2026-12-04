import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { allLines, lineText, parseHeading, type Line } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import { langStrings } from '@inkwell/shared/modules/formatting';
import type { Env } from '../../auth.js';
import { readDoc } from '../../collab.js';
import { projectBody } from '../../core/http/projectBody.js';
import { createDocument, writeDocAccess } from '../../kernel/document/repository.js';
import { translateTexts } from './provider.js';

export const translationRoutes = new Hono<Env>();

translationRoutes.post('/docs/:id/translate', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'), 'editor');
  const target = String(b.target || '').slice(0, 10);
  if (!target) throw new HTTPException(400, { message: 'Choose a target language' });
  const script = ydocToScript(readDoc(`doc:${doc.id}`));
  const src = script.meta.lang || 'en';
  const srcLang = langStrings(src);
  const dstLang = langStrings(target);
  // collect translatable strings: keep character names, translate extensions/headings smartly
  const jobs: { line: Line; prefix: string; text: string; suffix: string }[] = [];
  for (const l of allLines(script)) {
    const t = lineText(l);
    if (!t.trim() || l.type === 'pagebreak') continue;
    if (l.type === 'character') {
      const m = t.match(/^([^(]*?)(\s*\(.*\))?\s*$/);
      if (m?.[2]) jobs.push({ line: l, prefix: m[1] + ' (', text: m[2].trim().slice(1, -1), suffix: ')' });
      continue;
    }
    if (l.type === 'scene') {
      const h = parseHeading(t);
      const introIdx = srcLang.sceneIntros.findIndex((p) => t.toUpperCase().startsWith(p));
      const intro = introIdx >= 0 ? dstLang.sceneIntros[Math.min(introIdx, dstLang.sceneIntros.length - 1)] || srcLang.sceneIntros[introIdx] : '';
      const tIdx = srcLang.times.indexOf(h.time);
      const time = tIdx >= 0 && dstLang.times[tIdx] ? dstLang.times[tIdx] : h.time;
      jobs.push({ line: l, prefix: intro ? intro + ' ' : '', text: h.location, suffix: time ? ` - ${tIdx >= 0 ? time : '\u0000' + time}` : '' });
      continue;
    }
    if (l.type === 'transition') {
      const k = srcLang.transitions.indexOf(t.trim().toUpperCase());
      if (k >= 0 && dstLang.transitions[k]) {
        l.runs = [{ text: dstLang.transitions[k] }];
        continue;
      }
    }
    jobs.push({ line: l, prefix: '', text: t, suffix: '' });
  }
  // times of day not in the table also get translated
  const extra = jobs.filter((j) => j.suffix.includes('\u0000'));
  const texts = [...jobs.map((j) => j.text), ...extra.map((j) => j.suffix.replace(/^ - \u0000/, ''))];
  let translated: string[];
  try {
    translated = await translateTexts(texts, src, target);
  } catch (e) {
    throw new HTTPException(502, { message: (e as Error).message });
  }
  jobs.forEach((j, k) => {
    let suffix = j.suffix;
    const ei = extra.indexOf(j);
    if (ei >= 0) suffix = ` - ${translated[jobs.length + ei].toUpperCase()}`;
    const body = j.line.type === 'scene' ? translated[k].toUpperCase() : translated[k];
    const single = j.line.runs.length === 1 ? { ...j.line.runs[0] } : {};
    j.line.runs = [{ ...single, text: j.prefix + body + suffix }];
  });
  script.meta.lang = target;
  if (script.meta.titlePage?.title) {
    try {
      const [tt] = await translateTexts([script.meta.titlePage.title], src, target);
      script.meta.titlePage.title = tt;
    } catch {
      /* keep the original title */
    }
  }
  const { user, doc: current } = writeDocAccess(c, doc.id, 'editor');
  const d = createDocument(current.project_id, 'script', `${current.name} (${target.toUpperCase()})`, current.parent_id, user, script);
  return c.json({ document: d, lines: jobs.length });
});
