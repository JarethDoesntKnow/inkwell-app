import { TextSelection } from 'prosemirror-state';
import { screenplaySchema as schema, newId } from '@inkwell/shared/kernel';
import { useStore } from '../../lib/store.js';
import { currentLine } from '../../kernel/editor/lines.js';

export function insertPageBreak() {
  const v = useStore.getState().activeView;
  if (!v) return;
  const l = currentLine(v.state);
  const at = l ? (l.inColumns ? v.state.doc.resolve(l.pos).after(1) : l.pos + l.node.nodeSize) : v.state.doc.content.size;
  const tr = v.state.tr.insert(at, [schema.nodes.line.create({ id: newId('l'), type: 'pagebreak' }), schema.nodes.line.create({ id: newId('l'), type: 'action' })]);
  tr.setSelection(TextSelection.create(tr.doc, at + 3));
  v.dispatch(tr.scrollIntoView());
  v.focus();
}
