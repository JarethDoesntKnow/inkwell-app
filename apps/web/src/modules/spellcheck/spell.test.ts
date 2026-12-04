import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { expect, test, vi } from 'vitest';
import { spellPlugin } from './spell.js';

test('the spelling check skips character cues and character names in action', async () => {
  vi.useFakeTimers();
  const postMessage = vi.fn();
  vi.stubGlobal('Worker', class { postMessage = postMessage; });
  try {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.line.create({ type: 'character' }, schema.text('ZORBLAX (V.O.)')),
      schema.nodes.line.create({ type: 'action' }, schema.text('Zorblax runns.')),
    ]);
    const plugin = spellPlugin({ enabled: () => true, lang: () => 'en', onContext: vi.fn() });
    const view = { state: EditorState.create({ doc, plugins: [plugin] }), dispatch: vi.fn() };
    const lifecycle = plugin.spec.view!(view as unknown as EditorView);
    await vi.advanceTimersByTimeAsync(600);
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'check', words: ['runns'], lang: 'en', id: expect.any(Number) });
    lifecycle.destroy?.();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
