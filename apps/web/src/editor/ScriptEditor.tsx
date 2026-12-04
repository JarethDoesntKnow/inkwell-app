import { useMenuFocus } from '../kernel/ui/useMenuFocus.js';
import { isLazyLoading, subscribeLazyLoading } from '../kernel/ui/lazyLoading.js';
import { applyFilter } from '@inkwell/shared/modules/tagging-filters';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { ySyncPlugin, yCursorPlugin, undo, redo, ySyncPluginKey } from 'y-prosemirror';
import * as Y from 'yjs';
import { type Layout, sceneList } from '@inkwell/shared/modules/pagination';
import { type ScriptMeta, FRAGMENT, screenplaySchema as schema, pmDocToScript, ydocToScript, writeMeta } from '@inkwell/shared/kernel';
import { writeJson } from '@inkwell/shared/modules/transfer';
import { elementFormat, resolveFormat } from '@inkwell/shared/modules/formatting';
import { useDoc } from '../kernel/sync/useDoc.js';
import { useMeta } from '../lib/hooks.js';
import { ensureActiveCaretVisible } from '../lib/useMobileKeyboard.js';
import { useStore } from '../lib/store.js';
import { download } from '../lib/api.js';
import { commentsPlugin, commentsKey, readThread } from '#modules/collaboration-messages';
import { enterCommand, tabCommand, toggleMarkCmd, autocompletePlugin, docCharacters, docLocations, findPlugin, smartTypePlugin, typewriterPlugin, FindBar, ScriptToolbar } from '#modules/writing';
import { currentLine, lineAt } from '../kernel/editor/lines.js';
import { paginationPlugin, pageAt, repaginate } from '#modules/pagination';
import { idPlugin, mobileEnterPlugin, selectionSyncPlugin } from '../kernel/editor/plugins.js';
import { lockPlugin, sceneNumberPlugin } from '#modules/locking';
import { createTrackingPolicy } from '#modules/revisions';
import type { SpellSupport } from '../kernel/editor/SpellSupport.js';
import { formatCss, Ruler } from '#modules/formatting';
import { registerView, setLastFocused } from '../kernel/editor/registry.js';
import { openEditorContextMenu } from '../kernel/editor/contextMenu.js';
import type { Node as PMNode } from 'prosemirror-model';
import { projectDb } from '../kernel/document/projectRecords.js';
import { scriptHistoryPlugin } from '../kernel/editor/undo.js';
import { ActionHost, EditorOverlayHost } from '../core/modules/hosts.js';

let scopeSeq = 0;

export function ScriptEditor({ docId, tabId, spell, onDocumentChange }: {
  docId: string;
  tabId: string;
  spell: SpellSupport;
  onDocumentChange?: (docId: string, before: PMNode, after: PMNode, local: boolean) => void;
}) {
  const conn = useDoc(`doc:${docId}`);
  const comments = useDoc(`comments:${docId}`);
  const [meta, setMeta] = useMeta(conn?.ydoc);
  const mount = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [version, setVersion] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  const [reflow, setReflow] = useState(false);
  const reflowRef = useRef(false);
  reflowRef.current = reflow;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      // below ~600px the page would be unreadably small: reflow the script instead
      setReflow(w > 0 && w < 600);
      setFit(w > 0 ? Math.max(0.35, Math.min(1, (w - 24) / (8.5 * 96 + 70))) : 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [findOpen, setFindOpen] = useState<false | 'find' | 'replace'>(false);
  const [spellMenu, setSpellMenu] = useState<null | { x: number; y: number; word: string; from: number; to: number; list: string[]; request: symbol; view: EditorView; doc: EditorView['state']['doc'] }>(null);
  const spellFocus = useMenuFocus(spellMenu?.view.dom ?? null, () => setSpellMenu(null), spellMenu);
  const addToDictionary = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (spellMenu?.list.length && document.activeElement === addToDictionary.current) {
      spellFocus.ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    }
  }, [spellMenu?.list, spellFocus.ref]);
  const prefs = useStore((s) => s.prefs);
  const me = useStore((s) => s.me);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const filter = useStore((s) => s.filters[docId] || null);
  const scope = useMemo(() => `ink-${++scopeSeq}`, []);
  const layoutRef = useRef<Layout | null>(null);
  const metaRef = useRef<ScriptMeta | null>(meta);
  metaRef.current = meta;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const canEdit = !!project && (project.role === 'owner' || project.role === 'editor') && !conn?.readOnly;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useLayoutEffect(() => {
    if (!canEdit && spellMenu) spellFocus.dismiss();
  }, [canEdit, spellMenu]);

  const format = useMemo(() => resolveFormat(meta || undefined), [meta]);
  const formatRef = useRef(format);
  formatRef.current = format;

  // create the editor once the Y doc holds real content: after the server sync,
  // or from the local IndexedDB copy when offline (prevents a placeholder line
  // from being merged into an existing document)
  // A demotion can replace the Y.Doc under the same name. Its editor must wait
  // for content again, or ProseMirror can write a placeholder the server refuses.
  const readyLatch = useRef(conn);
  const readyNow = !!conn && (conn.provider.isSynced || (conn.localLoaded && (conn.ydoc.getXmlFragment(FRAGMENT).length > 0 || !navigator.onLine || conn.state === 'offline' || conn.state === 'error')));
  if (readyNow) readyLatch.current = conn;
  const ready = !!conn && readyLatch.current === conn;
  useEffect(() => {
    if (!conn || !mount.current || !ready) return;
    const ydoc = conn.ydoc;
    const frag = ydoc.getXmlFragment(FRAGMENT);
    const meRef = () => useStore.getState().me?.id || '';
    const pdb = projectDb(useStore.getState().projectId);
    const publishCursor = (st: EditorState, layout: Layout) => {
      if (!viewRef.current || (useStore.getState().activeView !== viewRef.current && useStore.getState().activeView)) return;
      const pi = pageAt(layout, st);
      const l = currentLine(st);
      const idx = st.selection.$from.index(0);
      let sceneIdx = 0;
      let sceneLabel = '';
      for (let i = 0, n = 0; i <= idx && i < st.doc.childCount; i++) {
        const c = st.doc.child(i);
        if (c.type === schema.nodes.line && c.attrs.type === 'scene') {
          n++;
          sceneIdx = n;
          sceneLabel = layout.sceneNumbers.get(c.attrs.id) || String(n);
        }
      }
      let words = 0;
      st.doc.descendants((n) => {
        if (n.type === schema.nodes.line) {
          if (!['note', 'synopsis', 'section'].includes(n.attrs.type)) {
            let t = '';
            n.forEach((c) => {
              if (!c.marks.some((m) => m.type === schema.marks.del)) t += c.text || '';
            });
            words += (t.match(/[\p{L}\p{N}'’-]+/gu) || []).length;
          }
          return false;
        }
        return true;
      });
      useStore.setState({ cursor: { docId, page: layout.pages[pi]?.label || '1', pages: layout.pages.length, scene: sceneLabel, sceneIndex: sceneIdx, words, lineType: (l?.node.attrs.type as string) || '', lineId: (l?.node.attrs.id as string) || '', minutes: layout.minutes } });
    };
    // feature context menus (breakdown tagging) come first; spelling and the browser menu otherwise
    const contextMenu = (v: EditorView, event?: MouseEvent) => {
      setSpellMenu(null);
      return openEditorContextMenu(v, event);
    };
    const keyboardContextMenu = (_state: EditorState, _dispatch?: unknown, v?: EditorView) => !!v && contextMenu(v);
    const tracking = createTrackingPolicy(() => metaRef.current?.revisions?.current, () => useStore.getState().toast('In a revision this change can’t be tracked, so it wasn’t made: lines with original words are not joined, and edits don’t cross a dual-dialogue or A/V block. Delete the words instead; they are struck through and can be rejected.', 'info'));
    const state = EditorState.create({
      schema,
      plugins: [
        selectionSyncPlugin(),
        mobileEnterPlugin(),
        ySyncPlugin(frag),
        sceneNumberPlugin(() => metaRef.current || ({ template: 'feature' } as ScriptMeta)),
        yCursorPlugin(conn.awareness, {
          cursorBuilder: (u: { name: string; color: string }) => {
            const c = document.createElement('span');
            c.className = 'collab-caret';
            c.style.borderColor = u.color;
            const l = document.createElement('span');
            l.className = 'collab-label';
            l.style.background = u.color;
            l.textContent = u.name;
            c.appendChild(l);
            return c;
          },
        }),
        // card and outline edits (origin 'cards') are undoable from the script too
        scriptHistoryPlugin(conn.ydoc),
        tracking.plugin,
        autocompletePlugin(
          {
            characters: (doc, cuePos) => [...docCharacters(doc, cuePos), ...pdb.characterNames()],
            locations: () => [...new Set([...docLocations(viewRef.current?.state.doc || state.doc), ...pdb.locationNames()])],
            lang: () => metaRef.current?.lang || 'en',
          },
          () => formatRef.current,
        ),
        keymap({
          ContextMenu: keyboardContextMenu,
          'Shift-F10': keyboardContextMenu,
          Enter: enterCommand(() => formatRef.current),
          Tab: tabCommand(() => formatRef.current),
          'Shift-Tab': tabCommand(() => formatRef.current, true),
          'Mod-z': undo,
          'Mod-y': redo,
          'Mod-Shift-z': redo,
          'Mod-b': toggleMarkCmd('bold'),
          'Mod-i': toggleMarkCmd('italic'),
          'Mod-u': toggleMarkCmd('underline'),
          'Shift-Enter': (st, dispatch) => {
            if (dispatch) dispatch(st.tr.insertText('\n'));
            return true;
          },
          Backspace: (st) => {
            if (prefsRef.current.showNotes || !st.selection.empty) return false;
            const { $from } = st.selection;
            if ($from.depth !== 1 || $from.parentOffset !== 0 || $from.index(0) === 0) return false;
            const prev = st.doc.child($from.index(0) - 1);
            return prev.type === schema.nodes.line && elementFormat(formatRef.current, prev.attrs.type as string).print === false;
          },
          Delete: (st) => {
            if (prefsRef.current.showNotes || !st.selection.empty) return false;
            const { $from } = st.selection;
            if ($from.depth !== 1 || $from.parentOffset !== $from.parent.content.size || $from.index(0) + 1 >= st.doc.childCount) return false;
            const next = st.doc.child($from.index(0) + 1);
            return next.type === schema.nodes.line && elementFormat(formatRef.current, next.attrs.type as string).print === false;
          },
        }),
        keymap(baseKeymap),
        lockPlugin(meRef, () => useStore.getState().toast('That line is locked by a collaborator.', 'error')),
        idPlugin(),
        smartTypePlugin(),
        findPlugin(),
        commentsPlugin(ydoc),
        spell.plugin({
          enabled: () => prefsRef.current.spellcheck === 'inkwell',
          lang: () => (metaRef.current?.lang || 'en').slice(0, 2),
          onContext: async (view, word, from, to, x, y) => {
            if (!canEditRef.current || !view.editable) return;
            const request = Symbol();
            const doc = view.state.doc;
            setSpellMenu({ x, y, word, from, to, list: [], request, view, doc });
            const list = await spell.suggest(word);
            setSpellMenu(m => m?.request !== request ? m :
              viewRef.current === view && view.state.doc === doc ? { ...m, list } : null);
          },
        }),
        typewriterPlugin(
          () => prefsRef.current.typewriter,
          () => !matchMedia('(prefers-reduced-motion: reduce)').matches && prefsRef.current.reducedMotion !== 'on',
        ),
        paginationPlugin({
          getMeta: () => metaRef.current || ({ template: 'feature' } as ScriptMeta),
          pageView: () => prefsRef.current.pageView && !reflowRef.current,
          // page breaks and the page count always follow the printed layout (as the
          // PDF does); struck text is shown or hidden on top of that
          includeDeleted: () => false,
          filter: () => filterRef.current,
          visibleBlocks: applyFilter,
          focusMode: () => prefsRef.current.focusMode,
          me: meRef,
          onAnchorsMoved: (anchors) => {
            const m = metaRef.current;
            if (m?.lockedPages?.locked) writeMeta(ydoc, { lockedPages: { ...m.lockedPages, anchors } });
          },
          onLayout: (layout, st) => {
            layoutRef.current = layout;
            publishCursor(st, layout);
          },
        }),
      ],
    });
    const view = new EditorView(mount.current, {
      state,
      editable: () => canEditRef.current && !isLazyLoading(),
      attributes: { class: 'pm-script', spellcheck: 'false', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Screenplay' },
      dispatchTransaction(this: EditorView, tr) {
        const v = this;
        if ((v as unknown as { isDestroyed: boolean }).isDestroyed || !(v as unknown as { docView: unknown }).docView) return;
        if (isLazyLoading() && (tr.docChanged || tr.storedMarksSet) && !tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return;
        const before = v.state;
        // in a revision draft, edits that would remove original text strike it instead
        tr = tracking.apply(v.state, tr);
        const ns = v.state.apply(tr);
        v.updateState(ns);
        if (tr.docChanged) onDocumentChange?.(docId, before.doc, ns.doc, !ySyncPluginKey.getState(ns) || !tr.getMeta(ySyncPluginKey)?.isChangeOrigin);
        if ((tr.selectionSet || tr.docChanged) && viewRef.current) {
          if (layoutRef.current) publishCursor(ns, layoutRef.current);
          if (document.documentElement.classList.contains('kb-open')) requestAnimationFrame(() => ensureActiveCaretVisible());
        }
        // the toolbar follows the line type and stored marks
        if (tr.selectionSet || tr.docChanged || tr.storedMarksSet) {
          setVersion((x) => x + 1);
        }
      },
      handleDOMEvents: {
        contextmenu: contextMenu,
        mousedown: (v, e) => {
          const w = (e.target as HTMLElement).closest?.('.pm-end, .pm-pb') as HTMLElement | null;
          if (!w) return false;
          e.preventDefault();
          const pos = w.classList.contains('pm-end') ? v.state.doc.content.size : v.posAtDOM(w, 0);
          v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(Math.min(pos, v.state.doc.content.size)), -1)));
          v.focus();
          return true;
        },
        focus: () => {
          useStore.setState({ activeView: view, activeDocId: docId });
          setLastFocused(view);
          return false;
        },
      },
    });
    const syncLoading = () => {
      view.dom.inert = isLazyLoading();
      view.setProps({});
    };
    syncLoading();
    const unsubscribeLoading = subscribeLazyLoading(syncLoading);
    viewRef.current = view;
    (view.dom as HTMLElement & { inkView?: EditorView }).inkView = view;
    const unreg = registerView(docId, view);
    // a view that becomes the active one after its first layout (another tab's
    // editor was active while it loaded) publishes its cursor then
    const unsubActive = useStore.subscribe((st, prev) => {
      if (st.activeView !== prev.activeView && st.activeView === view && layoutRef.current) publishCursor(view.state, layoutRef.current);
    });
    if (useStore.getState().activeDocId === docId || !useStore.getState().activeDocId) useStore.setState({ activeView: view, activeDocId: docId });
    return () => {
      unsubscribeLoading();
      unreg();
      unsubActive();
      if (useStore.getState().activeView === view) useStore.setState({ activeView: null });
      view.destroy();
      viewRef.current = null;
    };
  }, [conn, docId, ready, spell, onDocumentChange]);

  // if the caret sits inside a line hidden by showNotes=false, move it to the nearest visible line
  useEffect(() => {
    const v = viewRef.current;
    if (!v || prefs.showNotes) return;
    const isHidden = (t: string) => elementFormat(format, t).print === false;
    const doc = v.state.doc;
    const cur = currentLine(v.state);
    const end = lineAt(doc, v.state.selection.to);
    const fromHidden = !!cur && isHidden(cur.node.attrs.type as string);
    const toHidden = !!end && isHidden(end.node.attrs.type as string);
    if (!fromHidden && !toHidden) return;
    if (!fromHidden) {
      v.dispatch(v.state.tr.setSelection(TextSelection.create(doc, v.state.selection.from)).setMeta('addToHistory', false));
      return;
    }
    let before: number | null = null;
    let after: number | null = null;
    doc.descendants((n, pos) => {
      if (n.type !== schema.nodes.line) return true;
      if (!isHidden(n.attrs.type as string)) {
        if (pos < cur.pos) before = pos + 1 + n.content.size;
        else if (pos > cur.pos && after == null) after = pos + 1;
      }
      return false;
    });
    const dest = after ?? before;
    if (dest != null) v.dispatch(v.state.tr.setSelection(TextSelection.create(doc, dest)).setMeta('addToHistory', false));
  }, [prefs.showNotes, format, ready]);

  // repaginate when meta / prefs / filter change
  useEffect(() => {
    const v = viewRef.current;
    if (v) repaginate(v);
  }, [meta, prefs.pageView, prefs.showDeleted, prefs.focusMode, filter, prefs.spellcheck, reflow]);

  // editable state follows role / read-only connection
  useEffect(() => {
    viewRef.current?.setProps({});
  }, [canEdit]);

  // comment anchors -> decorations
  useEffect(() => {
    if (!comments) return;
    const threads = comments.ydoc.getMap<unknown>('threads');
    const upd = () => {
      const v = viewRef.current;
      if (!v) return;
      const list = [...threads.values()].flatMap((x) => { const t = readThread(x); return t ? [{ id: t.id, start: t.start, end: t.end, resolved: t.resolved }] : []; });
      v.dispatch(v.state.tr.setMeta(commentsKey, { threads: list }).setMeta('addToHistory', false));
    };
    const t = setTimeout(upd, 200);
    threads.observeDeep(upd);
    conn?.ydoc.on('update', debounceThreads);
    let dt: ReturnType<typeof setTimeout> | null = null;
    function debounceThreads(_u: Uint8Array, origin: unknown) {
      if (origin === null) return;
      if (dt) clearTimeout(dt);
      dt = setTimeout(upd, 300);
    }
    const unsub = useStore.subscribe((s, p) => {
      if (s.focusedThread !== p.focusedThread) {
        const v = viewRef.current;
        if (v) v.dispatch(v.state.tr.setMeta(commentsKey, { focused: s.focusedThread }));
      }
    });
    return () => {
      clearTimeout(t);
      threads.unobserveDeep(upd);
      conn?.ydoc.off('update', debounceThreads);
      unsub();
    };
  }, [comments, conn]);

  // keyboard: find / replace
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!viewRef.current || useStore.getState().activeView !== viewRef.current) return;
      if (useStore.getState().modal || document.querySelector('[aria-modal="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'h')) {
        e.preventDefault();
        setFindOpen(e.key === 'h' ? 'replace' : 'find');
      }
    };
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (viewRef.current && useStore.getState().activeView === viewRef.current) setFindOpen(d === 'replace' ? 'replace' : 'find');
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('inkwell:find', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('inkwell:find', onOpen);
    };
  }, []);

  const css = useMemo(() => (meta ? formatCss(format, meta, `.${scope}`) : ''), [format, meta, scope]);
  const view = viewRef.current;
  const zoom = reflow ? 1 : (prefs.zoom || 1) * fit;
  const loading = !ready;
  const saveCopy = () => {
    if (!conn || !ready) return;
    const name = project?.documents.find((doc) => doc.id === docId)?.name || 'Screenplay';
    download(`${name} - backup.json`, writeJson(ydocToScript(conn.ydoc)), 'application/json');
    useStore.getState().toast('Script backup downloaded.', 'success');
  };

  return (
    <div className={`script-tab ${prefs.focusMode ? 'focus-mode' : ''}`} data-tab={tabId}>
      <style>{css}</style>
      {view && !prefs.focusMode && <ScriptToolbar view={view} format={format} canEdit={canEdit} showNotes={prefs.showNotes} onToggleNotes={() => useStore.getState().setPrefs({ showNotes: !prefs.showNotes })} tools={<ActionHost slot="editor.toolbar" docId={docId} context={{ view, canEdit }} quiet />} onSaveCopy={saveCopy} onFormat={() => useStore.getState().set({ modal: { kind: 'format', docId } })} />}
      <div className="script-body">
        {prefs.showRuler && meta && (
          <Ruler view={view} format={format} meta={meta} onMeta={setMeta} version={version} readOnly={!canEdit} />
        )}
        {findOpen && view && <FindBar view={view} replace={findOpen === 'replace'} readOnly={!canEdit} onClose={() => { setFindOpen(false); view.focus(); }} />}
        {view && conn && <EditorOverlayHost docId={docId} view={view} conn={conn} version={version} canEdit={canEdit} />}
        {conn?.readOnly && <div className="readonly-banner">Read-only: you can {project?.role === 'commenter' ? 'comment on' : 'read'} this script.</div>}
        <div ref={scrollRef} className={`editor-scroll ${prefs.typewriter ? 'typewriter' : ''}`} tabIndex={0} role="region" aria-label="Script pages">
          <div
            className={`page-sheet ${scope} ${reflow ? 'reflow' : ''} ${prefs.pageView && !filter && !reflow ? 'page-view' : 'flow-view'} ${prefs.paper === 'white' ? 'paper-white' : ''} ${prefs.showDeleted ? '' : 'hide-deleted'} ${prefs.showNotes ? '' : 'hide-notes'} tpl-${meta?.template || 'feature'}`}
            style={{ zoom }}
            lang={meta?.lang || 'en'}
            spellCheck={prefs.spellcheck === 'browser'}
          >
            {loading && <div className="editor-loading">Loading script…</div>}
            <div ref={mount} className="pm-mount" />
          </div>
        </div>
      </div>
      {canEdit && spellMenu && (
        <div ref={spellFocus.ref} onKeyDown={spellFocus.onKeyDown} className="context-menu" role="menu" onMouseLeave={spellFocus.dismiss}>
          <div className="menu-title">“{spellMenu.word}”</div>
          {spellMenu.list.length === 0 && <div className="menu-item muted">No suggestions</div>}
          {spellMenu.list.map((s) => (
            <button
              key={s}
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const v = viewRef.current;
                if (v === spellMenu.view && v.state.doc === spellMenu.doc) {
                  v.dispatch(v.state.tr.insertText(s, spellMenu.from, spellMenu.to));
                }
                spellFocus.dismiss();
              }}
            >
              {s}
            </button>
          ))}
          <div className="menu-sep" />
          <button
            ref={addToDictionary}
            className="menu-item"
            role="menuitem"
            onClick={() => {
              spell.addWord(spellMenu.word);
              useStore.getState().setPrefs({ dictionary: [...new Set([...prefs.dictionary, spellMenu.word.toLowerCase()])] });
              spellFocus.dismiss();
              const v = viewRef.current;
              if (v === spellMenu.view) v.dispatch(v.state.tr.setMeta('repaginateNow', true));
            }}
          >
            Add to dictionary
          </button>
        </div>
      )}
    </div>
  );
}

/** Helper for other views: current scenes of a ProseMirror doc. */
export function scenesOfView(view: EditorView, meta: ScriptMeta) {
  return sceneList(pmDocToScript(view.state.doc, meta));
}

export type { Y };
