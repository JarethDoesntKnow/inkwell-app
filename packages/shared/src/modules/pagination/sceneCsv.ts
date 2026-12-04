import type { ScriptDoc } from '../../model.js';
import { csvCell } from '../../kernel/text/csv.js';
import { sceneList } from './scenes.js';

export function writeCsv(doc: ScriptDoc): string {
  const rows = sceneList(doc);
  const head = ['Scene', 'Heading', 'Int/Ext', 'Location', 'Time', 'Page', 'Length (eighths)', 'Length', 'Characters', 'Synopsis', 'Color'];
  const lines = [head.join(',')];
  const locked = !!doc.meta.sceneNumbers?.locked;
  for (const r of rows) {
    // the scene list follows print: a scene cut in a revision is OMITTED under locked numbers, else left out
    if (r.cut && !locked) continue;
    const row = r.cut ? [r.number, 'OMITTED', '', '', '', r.page, 0, '0', '', '', r.color] : [r.number, r.heading, r.intExt, r.location, r.time, r.page, r.eighths, r.lengthLabel, r.characters.join('; '), r.synopsis, r.color];
    lines.push(row.map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}
