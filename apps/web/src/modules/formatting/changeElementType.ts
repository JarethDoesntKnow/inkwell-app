import { runEditorCommand } from '../../kernel/editor/activeScript.js';
import { setLineType } from '../../kernel/editor/setLineType.js';

export function changeElementType(type: string) {
  return runEditorCommand(setLineType(type));
}
