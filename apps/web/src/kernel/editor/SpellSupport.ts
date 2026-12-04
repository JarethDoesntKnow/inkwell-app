import type { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

export interface SpellSupport {
  plugin(options: {
    enabled: () => boolean;
    lang: () => string;
    onContext: (view: EditorView, word: string, from: number, to: number, x: number, y: number) => void;
  }): Plugin;
  suggest(word: string): Promise<string[]>;
  addWord(word: string): void;
}
