import { type Command, TextSelection } from 'prosemirror-state';
import { currentLine } from './lines.js';

export function setLineType(type: string): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    if (!l) return false;
    if (dispatch) {
      const tr = state.tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type, ml: null, mr: null });
      const text = l.node.textContent;
      if (type === 'parenthetical' && !text) {
        tr.insertText('()', l.pos + 1);
        tr.setSelection(TextSelection.create(tr.doc, l.pos + 2));
      } else if (l.node.attrs.type === 'parenthetical' && type !== 'parenthetical' && /^\(.*\)$/.test(text)) {
        // strip parentheses when leaving parenthetical
        tr.delete(l.pos + 1 + text.length - 1, l.pos + 1 + text.length);
        tr.delete(l.pos + 1, l.pos + 2);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}
