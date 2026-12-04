import { type Format, columnBoxes, columnElementGeometry, langStrings } from '@inkwell/shared/modules/formatting';
import type { ScriptMeta } from '@inkwell/shared/kernel';

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** CSS that lays out every element exactly where the paginator puts it (12pt Courier, inches). */
export function formatCss(f: Format, meta: ScriptMeta, scope: string): string {
  const out: string[] = [];
  const lang = langStrings(meta.lang);
  for (const [id, e] of Object.entries(f.elements)) {
    const sel = `${scope} .el-${CSS.escape(id)}`;
    const ls = e.lineSpacing || 1;
    const rules = [
      `margin-left:${e.marginLeft}in`,
      `--el-left:${e.marginLeft}in`,
      `width:${e.width}in`,
      `margin-top:${e.spaceBefore * 12 - (ls > 1 ? 6 : 0)}pt`,
      ls > 1 ? `line-height:${12 * ls}pt;margin-bottom:-6pt` : '',
      e.uppercase ? 'text-transform:uppercase' : '',
      e.align && e.align !== 'left' ? `text-align:${e.align}` : '',
      e.bold ? 'font-weight:700' : '',
      e.italic ? 'font-style:italic' : '',
      e.underline ? 'text-decoration:underline' : '',
    ].filter(Boolean);
    out.push(`${sel}{${rules.join(';')}}`);
    if (e.prefix) out.push(`${sel}::before{content:"${esc(e.prefix)}"}`);
    if (e.suffix) out.push(`${sel}::after{content:"${esc(e.suffix)}"}`);
    if (e.pageBreakBefore) out.push(`${scope}.page-view .el-${CSS.escape(id)}:not(:first-child){margin-top:0}`);
    if (e.print === false) out.push(`${scope}.hide-notes .pm-script .el-${CSS.escape(id)}{display:none}`);
  }
  // column blocks
  for (const variant of ['dual', 'av', 'multi'] as const) {
    const count = variant === 'multi' ? meta.columnCount || 2 : 2;
    const boxes = columnBoxes(variant, count);
    boxes.forEach((b, i) => {
      const prevEnd = i === 0 ? 0 : boxes[i - 1].x + boxes[i - 1].w;
      out.push(`${scope} .columns-${variant} > .column:nth-child(${i + 1}){margin-left:${(b.x - prevEnd).toFixed(3)}in;width:${b.w}in}`);
      for (const id of Object.keys(f.elements)) {
        const g = columnElementGeometry(variant, id, b);
        out.push(`${scope} .columns-${variant} > .column:nth-child(${i + 1}) .el-${CSS.escape(id)}{margin-left:${(g.x - b.x).toFixed(3)}in;width:${g.w.toFixed(3)}in}`);
      }
    });
  }
  out.push(`${scope} .column > .el:first-child{margin-top:0}`);
  out.push(`${scope} .el.contd::after{content:" (${esc(lang.contd)})"}`);
  // revision colours
  for (const d of meta.revisions?.drafts || []) {
    out.push(`${scope} .rev[data-rev="${CSS.escape(d.id)}"]{--rev-color:${d.color}}`);
    out.push(`${scope} .el.has-rev[data-revmark="${CSS.escape(d.id)}"]{--rev-color:${d.color}}`);
  }
  for (const t of meta.tags || []) out.push(`${scope} .tag[data-tag="${CSS.escape(t.id)}"]{--tag-color:${t.color}}`);
  return out.join('\n');
}
