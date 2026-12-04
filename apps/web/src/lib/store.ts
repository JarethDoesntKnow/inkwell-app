import type { FilterSpec } from '@inkwell/shared/kernel';
import { create } from 'zustand';
import { webModules } from '../core/modules/current.js';
import { migratePreferences, migrateTab, type ExtensionPreferences, flatPreferenceDefaults } from '../core/modules/persistence.js';
import type { FlatPreferences, LegacyModals, LegacyRightPanelKinds, LegacyTabKinds, LeftPanelKinds, PanelPayloads, ViewPayloads } from '../core/modules/api.js';
import type { EditorView } from 'prosemirror-view';

export type TabKind = 'script' | 'admin' | keyof LegacyTabKinds | keyof ViewPayloads;

/** A part of a script to export or preview: page labels or scene IDs, inclusive. */
export interface ExportRange {
  kind: 'pages' | 'scenes';
  from: string;
  through: string;
}

export interface PdfPreviewSettings {
  recipients: string;
  titlePage: boolean;
  notes: boolean;
  range?: ExportRange;
}

export interface Tab {
  id: string;
  kind: TabKind;
  version?: number;
  payload?: unknown;
  docId?: string;
  /** Legacy navigation reference, retained when reading old layouts. */
  ref?: string;
  pdfSettings?: PdfPreviewSettings;
}
export interface Leaf {
  type: 'leaf';
  id: string;
  tabs: Tab[];
  active: string | null;
}
export interface Split {
  type: 'split';
  id: string;
  dir: 'row' | 'col';
  children: LayoutNode[];
  sizes: number[];
}
export type LayoutNode = Leaf | Split;

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  color: string;
  localProfile?: boolean;
}
export interface DocSummary {
  id: string;
  parentId: string | null;
  kind: 'script' | 'notes' | 'mindmap' | 'folder';
  name: string;
  sort: number;
  updatedAt: number;
}
export interface Project {
  id: string;
  name: string;
  folder: string;
  ownerId: string;
  hasPassword: boolean;
  groupId: string | null;
  groupRole: string;
  role: 'owner' | 'editor' | 'commenter' | 'viewer' | null;
  revisionAdmin: boolean;
  documents: DocSummary[];
  updatedAt: number;
}
export interface Integrations {
  registration: string;
  tts: { kind: string; configured: boolean; voices: string[] };
  translate: { kind: string; configured: boolean };
  video: { kind: string; configured: boolean; url: string };
  backup: { enabled: boolean; intervalHours: number; webdav: boolean; s3: boolean };
}

export interface Prefs extends FlatPreferences {
  hotkeys: Record<string, string>;
  zoom: number;
  focusMode: boolean;
  extensions: ExtensionPreferences;
}

export const DEFAULT_PREFS: Omit<Prefs, keyof FlatPreferences> = {
  hotkeys: {},
  zoom: 1,
  focusMode: false,
  extensions: {},
};

export interface CursorInfo {
  docId: string;
  page: string;
  pages: number;
  scene: string;
  sceneIndex: number;
  words: number;
  lineType: string;
  lineId: string;
  minutes: number;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
  action?: { label: string; run: () => void };
}

let n = 0;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();
export const uid = (p = 't') => `${p}${Date.now().toString(36)}${(n++).toString(36)}`;

function newLeaf(tabs: Tab[] = []): Leaf {
  return { type: 'leaf', id: uid('leaf'), tabs, active: tabs[0]?.id ?? null };
}

export type Modal =
  | null
  | { kind: 'extension'; modalKind: string; version: number; payload: unknown }
  | { kind: 'palette' }
  | { kind: 'loading-command'; id: string; opener?: HTMLElement | null; onCancel?: () => void }
  | { kind: 'switcher' }
  | { kind: 'settings'; section?: string }
  | { kind: 'shortcuts' }
  | { kind: 'prompt'; title: string; label: string; value: string; onSubmit: (v: string) => void; okLabel?: string }
  | { kind: 'confirm'; opener?: HTMLElement; title: string; body: string; okLabel?: string; danger?: boolean; onOk: () => void | Promise<void> }
  | LegacyModals[keyof LegacyModals];

export type RightTab = keyof LegacyRightPanelKinds | keyof PanelPayloads;
export type LeftTab = keyof LeftPanelKinds;

interface State {
  me: User | null;
  prefs: Prefs;
  integrations: Integrations | null;
  projects: Project[];
  projectId: string | null;
  layout: LayoutNode;
  activeLeaf: string;
  focusLoadingTab?: string;
  leftOpen: boolean;
  rightOpen: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  rightPayload: { version: number; payload: unknown };
  leftWidth: number;
  rightWidth: number;
  modal: Modal;
  cursor: CursorInfo | null;
  activeView: EditorView | null;
  activeDocId: string | null;
  toasts: Toast[];
  filters: Record<string, FilterSpec>;
  online: boolean;
  members: { id: string; name: string; email: string; color: string; role: string; revisionAdmin: boolean }[];
  focusedThread: string | null;
  databaseFocus: { kind: 'character' | 'location'; name: string } | null;
  /** Node the graph view should centre its local graph on next. */
  graphFocus: string | null;
  set: (p: Partial<State>) => void;
  setPrefs: (p: Partial<Prefs>) => void;
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  openTab: (tab: Omit<Tab, 'id'>, opts?: { split?: 'row' | 'col'; leafId?: string; background?: boolean; passive?: boolean }) => void;
  closeTab: (tabId: string) => void;
  activateTab: (leafId: string, tabId: string) => void;
  moveTab: (tabId: string, toLeaf: string, index?: number) => void;
  splitTab: (tabId: string, leafId: string, side: 'left' | 'right' | 'top' | 'bottom') => void;
  resize: (splitId: string, sizes: number[]) => void;
}

export function findLeaf(node: LayoutNode, id: string): Leaf | null {
  if (node.type === 'leaf') return node.id === id ? node : null;
  for (const c of node.children) {
    const f = findLeaf(c, id);
    if (f) return f;
  }
  return null;
}
export function allLeaves(node: LayoutNode): Leaf[] {
  return node.type === 'leaf' ? [node] : node.children.flatMap(allLeaves);
}
function leafOfTab(node: LayoutNode, tabId: string): Leaf | null {
  return allLeaves(node).find((l) => l.tabs.some((t) => t.id === tabId)) || null;
}
function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}
/** Remove empty leaves and collapse single-child splits. */
function normalize(node: LayoutNode): LayoutNode | null {
  if (node.type === 'leaf') return node.tabs.length ? node : null;
  const kids: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const nn = normalize(c);
    if (nn) {
      kids.push(nn);
      sizes.push(node.sizes[i] ?? 1);
    }
  });
  if (!kids.length) return null;
  if (kids.length === 1) return kids[0];
  const total = sizes.reduce((a, b) => a + b, 0);
  return { ...node, children: kids, sizes: sizes.map((s) => s / total) };
}

function loadPrefs(): Prefs {
  const defaults = { ...DEFAULT_PREFS, ...flatPreferenceDefaults(webModules()) };
  try {
    return { ...defaults, ...migratePreferences(webModules(), JSON.parse(localStorage.getItem('inkwell:prefs') || '{}')) };
  } catch {
    return defaults;
  }
}

function loadLayout(projectId: string | null): LayoutNode {
  if (projectId) {
    try {
      const l = JSON.parse(localStorage.getItem(`inkwell:layout:${projectId}`) || 'null');
      if (l) { for (const leaf of allLeaves(l)) leaf.tabs = leaf.tabs.map(t => migrateTab(webModules(), t as unknown as Record<string, unknown>) as unknown as Tab); return l; }
    } catch {
      /* ignore */
    }
  }
  return newLeaf([{ id: uid(), kind: 'welcome' }]);
}

export function saveLayout(projectId: string | null, layout: LayoutNode) {
  if (projectId) localStorage.setItem(`inkwell:layout:${projectId}`, JSON.stringify(layout));
}

const initialLayout = newLeaf([{ id: uid(), kind: 'welcome' }]);
const mobile = typeof window !== 'undefined' && window.innerWidth < 760;

export const useStore = create<State>((set, get) => ({
  me: null,
  prefs: { ...DEFAULT_PREFS } as Prefs,
  integrations: null,
  projects: [],
  projectId: null,
  layout: initialLayout,
  activeLeaf: initialLayout.id,
  leftOpen: !mobile,
  rightOpen: !mobile && window.innerWidth > 1100,
  leftTab: 'files',
  rightTab: 'outline',
  rightPayload: { version: 1, payload: {} },
  leftWidth: Number(localStorage.getItem('inkwell:leftWidth')) || 270,
  rightWidth: Number(localStorage.getItem('inkwell:rightWidth')) || 300,
  modal: null,
  cursor: null,
  activeView: null,
  activeDocId: null,
  toasts: [],
  filters: {},
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  members: [],
  focusedThread: null,
  databaseFocus: null,
  graphFocus: null,
  set: (p) => set(p),
  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p };
    localStorage.setItem('inkwell:prefs', JSON.stringify(prefs));
    set({ prefs });
    // sync to server (best effort)
    void fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefs: p }) }).catch(() => undefined);
  },
  toast: (text, kind = 'info', action) => {
    const scheduleDismiss = (id: number) => {
      const prev = toastTimers.get(id);
      if (prev) clearTimeout(prev);
      toastTimers.set(id, setTimeout(() => {
        toastTimers.delete(id);
        set({ toasts: get().toasts.filter((x) => x.id !== id) });
      }, kind === 'error' ? 7000 : 4000));
    };
    // the same message twice in a row (e.g. one per blocked keystroke) shows once and refreshes its timer
    const existing = get().toasts.find((x) => x.text === text && x.kind === kind);
    if (existing) {
      scheduleDismiss(existing.id);
      return;
    }
    const t: Toast = { id: ++n, text, kind, action };
    set({ toasts: [...get().toasts, t] });
    scheduleDismiss(t.id);
  },
  openTab: (tab, opts = {}) => {
    const s = get();
    tab = migrateTab(webModules(), tab as unknown as Record<string, unknown>) as unknown as Omit<Tab, 'id'>;
    let layout = clone(s.layout);
    // reuse an existing tab with the same doc+kind
    for (const l of allLeaves(layout)) {
      const ex = l.tabs.find((t) => t.kind === tab.kind && t.docId === tab.docId && (t.ref || '') === (tab.ref || '') && JSON.stringify(t.payload) === JSON.stringify(tab.payload) && !opts.split);
      if (ex) {
        l.active = ex.id;
        set({ layout, activeLeaf: l.id, focusLoadingTab: opts.passive ? undefined : ex.id });
        saveLayout(s.projectId, layout);
        return;
      }
    }
    const t = migrateTab(webModules(), { ...tab, id: uid() }) as unknown as Tab;
    if (opts.split) {
      const target = findLeaf(layout, opts.leafId || s.activeLeaf) || allLeaves(layout)[0];
      const leaf = newLeaf([t]);
      layout = insertBeside(layout, target.id, leaf, opts.split === 'row' ? 'right' : 'bottom');
      set({ layout, activeLeaf: leaf.id, focusLoadingTab: opts.passive ? undefined : t.id });
      saveLayout(s.projectId, layout);
      return;
    }
    const leaf = findLeaf(layout, opts.leafId || s.activeLeaf) || allLeaves(layout)[0];
    // replace a lone welcome tab
    const welcomeIdx = leaf.tabs.findIndex((x) => x.kind === 'welcome');
    if (welcomeIdx >= 0) leaf.tabs.splice(welcomeIdx, 1);
    leaf.tabs.push(t);
    if (!opts.background) leaf.active = t.id;
    set({ layout, activeLeaf: leaf.id, focusLoadingTab: opts.background || opts.passive ? undefined : t.id });
    saveLayout(s.projectId, layout);
  },
  closeTab: (tabId) => {
    const s = get();
    let layout = clone(s.layout);
    const leaf = leafOfTab(layout, tabId);
    if (!leaf) return;
    const i = leaf.tabs.findIndex((t) => t.id === tabId);
    leaf.tabs.splice(i, 1);
    if (leaf.active === tabId) leaf.active = leaf.tabs[Math.max(0, i - 1)]?.id ?? null;
    let norm = normalize(layout);
    if (!norm) norm = newLeaf([{ id: uid(), kind: 'welcome' }]);
    layout = norm;
    const leaves = allLeaves(layout);
    const activeLeaf = leaves.find((l) => l.id === s.activeLeaf)?.id || leaves[0].id;
    set({ layout, activeLeaf });
    saveLayout(s.projectId, layout);
  },
  activateTab: (leafId, tabId) => {
    const layout = clone(get().layout);
    const leaf = findLeaf(layout, leafId);
    if (!leaf) return;
    leaf.active = tabId;
    set({ layout, activeLeaf: leafId, focusLoadingTab: tabId });
    saveLayout(get().projectId, layout);
  },
  moveTab: (tabId, toLeaf, index) => {
    const s = get();
    let layout = clone(s.layout);
    const from = leafOfTab(layout, tabId);
    const to = findLeaf(layout, toLeaf);
    if (!from || !to) return;
    const i = from.tabs.findIndex((t) => t.id === tabId);
    const [tab] = from.tabs.splice(i, 1);
    if (from.active === tabId) from.active = from.tabs[Math.max(0, i - 1)]?.id ?? null;
    const at = index == null ? to.tabs.length : Math.min(index, to.tabs.length);
    to.tabs.splice(at, 0, tab);
    to.active = tab.id;
    layout = normalize(layout) || newLeaf([{ id: uid(), kind: 'welcome' }]);
    set({ layout, activeLeaf: findLeaf(layout, toLeaf) ? toLeaf : allLeaves(layout)[0].id });
    saveLayout(s.projectId, layout);
  },
  splitTab: (tabId, leafId, side) => {
    const s = get();
    let layout = clone(s.layout);
    const from = leafOfTab(layout, tabId);
    if (!from) return;
    if (from.id === leafId && from.tabs.length === 1) return;
    const i = from.tabs.findIndex((t) => t.id === tabId);
    const [tab] = from.tabs.splice(i, 1);
    if (from.active === tabId) from.active = from.tabs[Math.max(0, i - 1)]?.id ?? null;
    const leaf = newLeaf([tab]);
    layout = insertBeside(layout, leafId, leaf, side);
    layout = normalize(layout) || leaf;
    set({ layout, activeLeaf: leaf.id });
    saveLayout(s.projectId, layout);
  },
  resize: (splitId, sizes) => {
    const layout = clone(get().layout);
    const walk = (n: LayoutNode) => {
      if (n.type === 'split') {
        if (n.id === splitId) n.sizes = sizes;
        n.children.forEach(walk);
      }
    };
    walk(layout);
    set({ layout });
    saveLayout(get().projectId, layout);
  },
}));

function insertBeside(root: LayoutNode, targetId: string, leaf: Leaf, side: 'left' | 'right' | 'top' | 'bottom'): LayoutNode {
  const dir: 'row' | 'col' = side === 'left' || side === 'right' ? 'row' : 'col';
  const before = side === 'left' || side === 'top';
  const rec = (n: LayoutNode): LayoutNode => {
    if (n.type === 'leaf') {
      if (n.id !== targetId) return n;
      return { type: 'split', id: uid('split'), dir, children: before ? [leaf, n] : [n, leaf], sizes: [0.5, 0.5] };
    }
    const idx = n.children.findIndex((c) => c.type === 'leaf' && c.id === targetId);
    if (idx >= 0 && n.dir === dir) {
      const children = [...n.children];
      const sizes = [...n.sizes];
      const half = sizes[idx] / 2;
      sizes[idx] = half;
      children.splice(before ? idx : idx + 1, 0, leaf);
      sizes.splice(before ? idx : idx + 1, 0, half);
      return { ...n, children, sizes };
    }
    return { ...n, children: n.children.map(rec) };
  };
  return rec(root);
}

export function useLayoutFor(projectId: string | null) {
  const layout = loadLayout(projectId);
  const leaves = allLeaves(layout);
  useStore.setState({ layout, activeLeaf: leaves[0].id, projectId, focusLoadingTab: undefined });
}

export const store = useStore;

export function hydratePreferences() { useStore.setState({ prefs: loadPrefs() }); }
