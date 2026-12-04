import { describe, expect, test } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
// builder: @inkwell/shared root barrel was split into kernel and module subpath exports
import { blocksToPmJson, screenplaySchema as schema, seqIds } from '@inkwell/shared/kernel';
import { resolveFormat } from '@inkwell/shared/modules/formatting';
import { parseFountain } from '@inkwell/shared/modules/transfer';
// builder: commands moved to modules/writing/commands.ts and currentLine moved to kernel/editor/lines.ts
import { currentLine } from '../../kernel/editor/lines.js';
import { enterCommand } from './commands.js';

const format = resolveFormat(undefined);
const enter = enterCommand(() => format);

function make(src: string) {
  const doc = schema.nodeFromJSON(blocksToPmJson(parseFountain(src, { genId: seqIds() }).blocks));
  return EditorState.create({ schema, doc });
}

function lines(st: EditorState): string[] {
  const out: string[] = [];
  st.doc.descendants((n) => {
    if (n.type !== schema.nodes.line) return true;
    out.push(`${n.attrs.type}:${n.textContent}`);
    return false;
  });
  return out;
}

function selectLine(st: EditorState, index: number, offset: 'start' | 'end' | number): EditorState {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += st.doc.child(i).nodeSize;
  const node = st.doc.child(index);
  const off = offset === 'start' ? 0 : offset === 'end' ? node.content.size : offset;
  return st.apply(st.tr.setSelection(TextSelection.create(st.doc, pos + 1 + off)));
}

function pressEnter(st: EditorState): EditorState {
  let next = st;
  const ok = enter(st, (tr) => {
    next = st.apply(tr);
  });
  expect(ok).toBe(true);
  return next;
}

describe('enterCommand', () => {
  test('Enter at start of a synopsis line inserts a focused action line instead of another synopsis', () => {
    let st = make("INT. JANE'S APARTMENT - MORNING\n\n= [PROLOGUE & PREP] Jane wakes up.\n\nINT. K'S BACKROOM - DAY\n");
    st = selectLine(st, 1, 'start');
    expect(currentLine(st)?.node.attrs.type).toBe('synopsis');

    // First Enter opens a blank action line above the synopsis and places the caret inside it.
    st = pressEnter(st);
    expect(lines(st)).toEqual([
      "scene:INT. JANE'S APARTMENT - MORNING",
      'action:',
      'synopsis:[PROLOGUE & PREP] Jane wakes up.',
      "scene:INT. K'S BACKROOM - DAY",
    ]);
    expect(currentLine(st)?.node.attrs.type).toBe('action');
    expect(currentLine(st)?.node.textContent).toBe('');

    // Repeated Enter presses cycle element state: action -> scene -> character -> action.
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('scene');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('character');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('action');
    expect(lines(st)).toEqual([
      "scene:INT. JANE'S APARTMENT - MORNING",
      'action:',
      'synopsis:[PROLOGUE & PREP] Jane wakes up.',
      "scene:INT. K'S BACKROOM - DAY",
    ]);
  });

  test('Enter at end of a synopsis line opens an action line and cycles on further Enters', () => {
    let st = make("INT. JANE'S APARTMENT - MORNING\n\n= [PROLOGUE & PREP] Jane wakes up.\n");
    st = selectLine(st, 1, 'end');
    st = pressEnter(st);
    expect(lines(st)).toEqual([
      "scene:INT. JANE'S APARTMENT - MORNING",
      'synopsis:[PROLOGUE & PREP] Jane wakes up.',
      'action:',
    ]);
    expect(currentLine(st)?.node.attrs.type).toBe('action');

    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('scene');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('character');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('action');
  });

  test('Enter on an empty, whitespace-only, or zero-width line cycles element state cleanly', () => {
    let st = make('INT. ROOM - DAY\n\n=  \n');
    st = selectLine(st, 1, 'end');
    expect(currentLine(st)?.node.attrs.type).toBe('synopsis');

    st = pressEnter(st);
    expect(lines(st)).toEqual(['scene:INT. ROOM - DAY', 'action:']);
    expect(currentLine(st)?.node.attrs.type).toBe('action');

    // Simulate a zero-width space left behind by a mobile keyboard
    const l = currentLine(st)!;
    st = st.apply(st.tr.insertText('\u200b', l.pos + 1));
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('scene');
    expect(currentLine(st)?.node.textContent).toBe('');
  });

  test('Enter at start of a scene, note, or section inserts a blank action line above with caret inside', () => {
    let st = make('# ACT ONE\n\n[[A note]]\n\nINT. ROOM - DAY\n');
    st = selectLine(st, 2, 'start');
    st = pressEnter(st);
    expect(lines(st)).toEqual(['section:ACT ONE', 'note:A note', 'action:', 'scene:INT. ROOM - DAY']);
    expect(currentLine(st)?.node.attrs.type).toBe('action');
    expect(currentLine(st)?.node.textContent).toBe('');
  });

  test('Enter after action still moves to scene first (preserving double-Enter scene heading flow)', () => {
    let st = make('INT. ROOM - DAY\n\nJane opens the window.\n');
    st = selectLine(st, 1, 'end');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('action');
    st = pressEnter(st);
    expect(currentLine(st)?.node.attrs.type).toBe('scene');
  });
});
