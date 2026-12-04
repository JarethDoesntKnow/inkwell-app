import type { EditorView } from 'prosemirror-view';

/**
 * A feature's context menu for the script editor. It runs on right-click (with
 * the mouse event) and on the ContextMenu / Shift+F10 keys (without one), and
 * returns true when it opened a menu.
 */
export type EditorContextMenu = (view: EditorView, event?: MouseEvent) => boolean;

const menus = new WeakMap<EditorView, Set<EditorContextMenu>>();

export function addEditorContextMenu(view: EditorView, menu: EditorContextMenu) {
  let set = menus.get(view);
  if (!set) menus.set(view, (set = new Set()));
  set.add(menu);
  return () => { set.delete(menu); };
}

/** Offers the event to each registered menu in turn; false lets the editor's plugins (spelling) or the browser handle it. */
export function openEditorContextMenu(view: EditorView, event?: MouseEvent) {
  for (const menu of menus.get(view) ?? []) if (menu(view, event)) return true;
  return false;
}
