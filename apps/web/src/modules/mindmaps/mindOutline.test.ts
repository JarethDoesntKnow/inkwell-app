import { describe, expect, test } from 'vitest';
import { mindOutline } from './mindOutline.js';

describe('mind map outline export', () => {
  test('tree in position order', () => {
    const mind = { nodes: { r: { id: 'r', text: 'Story', x: 0, y: 0 }, b: { id: 'b', text: 'Act two', x: 0, y: 20 }, a: { id: 'a', text: 'Act one', x: 0, y: 10 } }, edges: { e1: { from: 'r', to: 'a' }, e2: { from: 'r', to: 'b' } } };
    expect(mindOutline(mind, '- ')).toBe('- Story\n  - Act one\n  - Act two\n');
  });
  test('nodes joined only in a loop are still listed', () => {
    const mind = { nodes: { p: { id: 'p', text: 'Parent', x: 0, y: 0 }, c: { id: 'c', text: 'Child', x: 0, y: 10 } }, edges: { e1: { from: 'p', to: 'c' }, e2: { from: 'c', to: 'p' } } };
    expect(mindOutline(mind, '- ')).toBe('- Parent\n  - Child\n');
    expect(mindOutline(mind, '')).toBe('Parent\n  Child\n');
  });
});
