import { ScriptEditor as Editor } from '../editor/ScriptEditor.js';
import { addWord, spellPlugin, suggest } from '../modules/spellcheck/index.js';

import { trackWords } from '#modules/goals';

const spell = { plugin: spellPlugin, suggest, addWord };

export function ScriptEditor(props: { docId: string; tabId: string }) {
  return <Editor {...props} spell={spell} onDocumentChange={trackWords} />;
}
