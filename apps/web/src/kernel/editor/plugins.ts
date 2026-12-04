import { Plugin, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { newId, screenplaySchema as schema } from '@inkwell/shared/kernel';

// ---------------------------------------------------------------------------
// Key commands act on where the caret really is: a click (or End/Home) moves
// the DOM caret immediately, but the editor only learns about it from the
// asynchronous selectionchange event. A key pressed in between would run on the
// old selection (e.g. Enter splitting a line elsewhere), so sync first.

export function selectionSyncPlugin() {
  return new Plugin({
    props: {
      handleKeyDown(view) {
        (view as unknown as { domObserver?: { flush(): void } }).domObserver?.flush();
        return false;
      },
    },
  });
}

type PMViewInternals = {
  domObserver?: { flush(): void };
  input?: {
    shiftKey?: boolean;
    lastKeyCode?: number | null;
    lastKeyCodeTime?: number;
    lastKeyDispatched?: boolean;
    lastIOSEnter?: number;
    lastIOSEnterFallbackTimeout?: ReturnType<typeof setTimeout>;
  };
};

/**
 * Mobile virtual keyboards (iOS Safari, Android Gboard/Samsung Keyboard) often
 * bypass ProseMirror keydown Enter handling (keyCode 229, composition races, or
 * iOS/Android keydown suppression) and deliver Return via `beforeinput`
 * (`insertParagraph` / `insertLineBreak`). Intercepting cancelable paragraph
 * breaks here routes them through the exact same handleKeyDown chain
 * (selection sync -> autocomplete -> enterCommand) so Enter advances and cycles
 * screenplay element states reliably on phones and tablets.
 */
export function mobileEnterPlugin() {
  let lastTrustedEnterKeydownAt = 0;
  return new Plugin({
    props: {
      handleKeyDown(_view, e) {
        if (e.isTrusted && e.key === 'Enter') lastTrustedEnterKeydownAt = Date.now();
        return false;
      },
      handleDOMEvents: {
        keyup() {
          lastTrustedEnterKeydownAt = 0;
          return false;
        },
        beforeinput(view, rawEvent) {
          const e = rawEvent as InputEvent;
          if (e.defaultPrevented || !view.editable) return false;
          const isParagraph = e.inputType === 'insertParagraph';
          const isLineBreak = e.inputType === 'insertLineBreak' || (e.inputType === 'insertText' && e.data === '\n');
          if (!isParagraph && !isLineBreak) return false;
          if (Date.now() - lastTrustedEnterKeydownAt < 50) return false;
          const internals = view as unknown as PMViewInternals;
          const input = internals.input;
          if (!e.cancelable) {
            if (input) {
              input.lastKeyDispatched = false;
              input.lastKeyCode = 13;
              input.lastKeyCodeTime = Date.now();
            }
            return false;
          }
          internals.domObserver?.flush();
          const shiftKey = Boolean(isLineBreak && input?.shiftKey);
          const synthetic = new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            shiftKey,
            bubbles: true,
            cancelable: true,
          });
          const handled = Boolean(view.someProp('handleKeyDown', (f) => f(view, synthetic)));
          if (!handled) return false;
          e.preventDefault();
          if (input) {
            input.lastIOSEnter = 0;
            if (input.lastIOSEnterFallbackTimeout != null) {
              clearTimeout(input.lastIOSEnterFallbackTimeout);
              input.lastIOSEnterFallbackTimeout = undefined;
            }
            input.lastKeyDispatched = true;
          }
          return true;
        },
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Unique ids for every line and column block

export function idPlugin() {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      // a split copies the line's id; the line that keeps the original words
      // keeps it (then the first non-empty one, then the first) and the other
      // copies get fresh ids
      const byId = new Map<string, { pos: number; node: PMNode }[]>();
      const fresh: { pos: number; node: PMNode }[] = [];
      state.doc.descendants((n, pos) => {
        if (n.type === schema.nodes.line || n.type === schema.nodes.columns) {
          const id = n.attrs.id as string | null;
          if (!id) fresh.push({ pos, node: n });
          else (byId.get(id) || byId.set(id, []).get(id)!).push({ pos, node: n });
        }
        return n.type !== schema.nodes.line;
      });
      for (const group of byId.values()) {
        if (group.length < 2) continue;
        // original words: text not added in a revision, or struck text
        const original = (n: PMNode) => {
          let o = false;
          n.forEach((t) => {
            if (t.isText && (t.marks.some((m) => m.type === schema.marks.del) || !t.marks.some((m) => m.type === schema.marks.rev))) o = true;
          });
          return o;
        };
        const keep = group.find((g) => g.node.type !== schema.nodes.line || original(g.node)) ?? group.find((g) => g.node.content.size > 0) ?? group[0];
        for (const g of group) if (g !== keep) fresh.push(g);
      }
      let tr: Transaction | null = null;
      for (const { pos, node } of fresh) {
        tr = tr || state.tr;
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, id: newId(node.type === schema.nodes.line ? 'l' : 'c') });
      }
      if (tr) (tr as Transaction).setMeta('allowLocked', true);
      return tr;
    },
  });
}
