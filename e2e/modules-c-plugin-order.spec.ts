import { expect, test } from '@playwright/test';
import type { EditorView } from 'prosemirror-view';
import { asAdmin, newProject } from './helpers';

test('screenplay plugins keep their transaction and keyboard precedence', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Editor plugin order');
  const order = await page.locator('.pm-script:visible').evaluate((element) => {
    const view = (element as HTMLElement & { inkView: EditorView }).inkView;
    return view.state.plugins.map(({ spec }) => {
      const key = (spec.key as { key?: string } | undefined)?.key;
      if (key) return key.split('$')[0];
      if (spec.filterTransaction) return 'line locks';
      if (spec.appendTransaction && spec.props?.handleTextInput) return 'revision tracking';
      if (spec.appendTransaction) {
        const source = spec.appendTransaction.toString();
        if (source.includes('sceneNumber')) return 'scene numbers';
        if (source.includes('allowLocked')) return 'ID repair';
        if (source.includes('parenthetical')) return 'smart typing';
      }
      if (spec.view) return 'typewriter';
      if (spec.props?.handleKeyDown && spec.props?.handleDOMEvents) return 'mobile enter';
      if (spec.props?.handleKeyDown) return Object.keys(spec).includes('props') ? 'keyboard handler' : 'unknown';
      return 'unknown';
    });
  });
  expect(order).toEqual([
    'keyboard handler', 'mobile enter', 'y-sync', 'scene numbers', 'yjs-cursor', 'y-undo', 'revision tracking',
    'autocomplete', 'keyboard handler', 'keyboard handler', 'line locks', 'ID repair', 'smart typing',
    'find', 'comments', 'spell', 'typewriter', 'pagination',
  ]);
});
