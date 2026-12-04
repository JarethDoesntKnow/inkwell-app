import { emptyDoc, newId, type Line, type ScriptDoc } from '../../model.js';

export function templateDoc(template: string, title: string): ScriptDoc {
  const doc = emptyDoc(template);
  doc.meta.titlePage = { title, credit: 'Written by' };
  const L = (type: string, text = ''): Line => ({ kind: 'line', id: newId('l'), type, runs: text ? [{ text }] : [] });
  if (template === 'av') {
    doc.blocks = [L('scene', ''), { kind: 'columns', id: newId('c'), variant: 'av', columns: [[L('video', '')], [L('audio', '')]] }];
  } else if (template === 'multicolumn') {
    doc.meta.columnCount = 2;
    doc.blocks = [L('section', ''), { kind: 'columns', id: newId('c'), variant: 'multi', columns: [[L('text', '')], [L('text', '')]] }];
  } else if (template === 'multicam' || template === 'singlecam') {
    doc.blocks = [L('section', 'ACT ONE'), L('scene', '')];
    doc.blocks[0] = { ...(doc.blocks[0] as Line), level: 1 };
  } else if (template === 'stageplay') {
    doc.blocks = [{ ...L('section', 'ACT I'), level: 1 }, L('scene', 'SCENE 1'), L('action', '')];
  } else doc.blocks = [L('scene', '')];
  return doc;
}
