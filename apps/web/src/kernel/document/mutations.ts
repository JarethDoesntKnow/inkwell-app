/**
 * Direct operations on the shared screenplay Y.XmlFragment, used by views
 * that don't own an editor (cards, outline, canvas). Every client sees the
 * change immediately, including open script editors.
 */
import * as Y from 'yjs';
import { FRAGMENT } from '@inkwell/shared/kernel';
import { cardTransaction } from '../editor/undo.js';

function frag(ydoc: Y.Doc) {
  return ydoc.getXmlFragment(FRAGMENT);
}
function isLine(n: unknown, type?: string): n is Y.XmlElement {
  return n instanceof Y.XmlElement && n.nodeName === 'line' && (!type || n.getAttribute('type') === type);
}
function attr(n: Y.XmlElement, k: string) {
  return n.getAttribute(k) as string | undefined;
}

function sceneSpanIn(arr: unknown[], sceneId: string): [number, number] | null {
  const s = arr.findIndex((n) => isLine(n, 'scene') && attr(n as Y.XmlElement, 'id') === sceneId);
  if (s < 0) return null;
  let e = s + 1;
  while (e < arr.length && !isLine(arr[e], 'scene') && !isLine(arr[e], 'section')) e++;
  return [s, e];
}

function sectionIndexIn(arr: unknown[], sectionId: string): number {
  return arr.findIndex((n) => isLine(n, 'section') && attr(n as Y.XmlElement, 'id') === sectionId);
}

/** [start, end) top-level indexes of the scene that starts with heading `sceneId`. */
export function sceneSpan(ydoc: Y.Doc, sceneId: string): [number, number] | null {
  return sceneSpanIn(frag(ydoc).toArray(), sceneId);
}

export interface SceneRevisionPolicy {
  draftOf(doc: Y.Doc): string | null;
  line(type: string, text: string, draft: string | null): Y.XmlElement;
  replaceText(line: Y.XmlElement, text: string, draft: string | null): void;
  deleteTracked(nodes: readonly (Y.XmlElement | Y.XmlText | Y.XmlHook)[], draft: string): void;
}

export interface SceneMutationOptions {
  actor(): string;
  lockedByOther(holder: string | undefined, actor: string): boolean;
  onLockRefused(): void;
  revisions: SceneRevisionPolicy;
}

export function createSceneMutations({ actor, lockedByOther, onLockRefused, revisions }: SceneMutationOptions) {
  /**
   * Whether a scene has lines locked by someone other than `me`. Card and outline
   * edits respect line locks like the editor does.
   */
  function sceneLockedByOther(ydoc: Y.Doc, sceneId: string, me: string): boolean {
    const span = sceneSpan(ydoc, sceneId);
    if (!span) return false;
    let locked = false;
    const visit = (n: unknown) => {
      if (!(n instanceof Y.XmlElement)) return;
      if (n.nodeName === 'line') {
        const by = n.getAttribute('lockedBy') as string | undefined;
        if (lockedByOther(by, me)) locked = true;
        return;
      }
      for (const c of n.toArray()) visit(c);
    };
    for (const n of frag(ydoc).toArray().slice(span[0], span[1])) visit(n);
    return locked;
  }

  /** True when the scene can be changed; otherwise explains why (a collaborator's lock). */
  function unlocked(ydoc: Y.Doc, sceneId: string): boolean {
    const me = actor();
    if (!sceneLockedByOther(ydoc, sceneId, me)) return true;
    onLockRefused();
    return false;
  }

  function moveSceneToIndex(ydoc: Y.Doc, sceneId: string, resolveTarget: (arr: unknown[]) => number | null) {
    const f = frag(ydoc);
    const initial = f.toArray();
    const initialSpan = sceneSpanIn(initial, sceneId);
    if (!initialSpan) return;
    const initialTarget = resolveTarget(initial);
    if (initialTarget == null || initialTarget < 0 || initialTarget > initial.length) return;
    if (initialTarget >= initialSpan[0] && initialTarget <= initialSpan[1]) return;
    cardTransaction(ydoc, () => {
      const arr = f.toArray();
      const span = sceneSpanIn(arr, sceneId);
      if (!span) return;
      const target = resolveTarget(arr);
      if (target == null || target < 0 || target > arr.length) return;
      if (target >= span[0] && target <= span[1]) return;
      const clones = arr.slice(span[0], span[1]).map((n) => (n as Y.XmlElement).clone());
      f.delete(span[0], span[1] - span[0]);
      const at = target > span[0] ? target - (span[1] - span[0]) : target;
      f.insert(at, clones);
    });
  }

  /** Move a scene (heading + content) before another scene (or to the end). */
  function moveScene(ydoc: Y.Doc, sceneId: string, beforeSceneId: string | null) {
    if (sceneId === beforeSceneId) return;
    moveSceneToIndex(ydoc, sceneId, (arr) => {
      if (!beforeSceneId) return arr.length;
      const s2 = sceneSpanIn(arr, beforeSceneId);
      return s2 ? s2[0] : null;
    });
  }

  /** Move a scene (heading + content) immediately after another scene (staying inside that scene's section). */
  function moveSceneAfter(ydoc: Y.Doc, sceneId: string, afterSceneId: string) {
    if (sceneId === afterSceneId) return;
    moveSceneToIndex(ydoc, sceneId, (arr) => {
      const s2 = sceneSpanIn(arr, afterSceneId);
      return s2 ? s2[1] : null;
    });
  }

  /** Move a scene to sit right after a section (act/sequence) heading and its synopses/notes. */
  function moveSceneToSection(ydoc: Y.Doc, sceneId: string, sectionId: string) {
    moveSceneToIndex(ydoc, sceneId, (arr) => {
      const idx = sectionIndexIn(arr, sectionId);
      if (idx < 0) return null;
      let at = idx + 1;
      while (at < arr.length && isLine(arr[at]) && ['synopsis', 'note'].includes(String(attr(arr[at] as Y.XmlElement, 'type')))) at++;
      return at;
    });
  }

  /** Move a scene to the end of a section (right before the next section of the same or higher level). */
  function moveSceneToSectionEnd(ydoc: Y.Doc, sceneId: string, sectionId: string) {
    moveSceneToIndex(ydoc, sceneId, (arr) => {
      const idx = sectionIndexIn(arr, sectionId);
      if (idx < 0) return null;
      const level = Number(attr(arr[idx] as Y.XmlElement, 'level') || 1);
      let at = idx + 1;
      while (at < arr.length) {
        if (isLine(arr[at], 'section') && Number(attr(arr[at] as Y.XmlElement, 'level') || 1) <= level) break;
        at++;
      }
      return at;
    });
  }

  /** Move a scene to sit directly before a section heading (at the end of whatever precedes it). */
  function moveSceneBeforeSection(ydoc: Y.Doc, sceneId: string, sectionId: string) {
    moveSceneToIndex(ydoc, sceneId, (arr) => {
      const idx = sectionIndexIn(arr, sectionId);
      return idx < 0 ? null : idx;
    });
  }

  function setSynopsis(ydoc: Y.Doc, sceneId: string, text: string) {
    const f = frag(ydoc);
    cardTransaction(ydoc, () => {
      const span = sceneSpan(ydoc, sceneId);
      if (!span) return;
      const arr = f.toArray();
      for (let i = span[0] + 1; i < span[1]; i++) {
        if (isLine(arr[i], 'synopsis')) {
          const draft = revisions.draftOf(ydoc);
          if (!text.trim() && !draft) f.delete(i, 1);
          else revisions.replaceText(arr[i] as Y.XmlElement, text, draft);
          return;
        }
      }
      if (text.trim()) f.insert(span[0] + 1, [revisions.line('synopsis', text, revisions.draftOf(ydoc))]);
    });
  }

  function setHeading(ydoc: Y.Doc, sceneId: string, text: string) {
    const arr = frag(ydoc).toArray();
    const el = arr.find((n) => isLine(n, 'scene') && attr(n as Y.XmlElement, 'id') === sceneId) as Y.XmlElement | undefined;
    if (el) cardTransaction(ydoc, () => revisions.replaceText(el, text, revisions.draftOf(ydoc)));
  }

  function setLineAttr(ydoc: Y.Doc, lineId: string, key: string, value: string | null) {
    const walk = (n: Y.XmlFragment | Y.XmlElement): Y.XmlElement | null => {
      for (const c of n.toArray()) {
        if (c instanceof Y.XmlElement) {
          if (c.nodeName === 'line' && c.getAttribute('id') === lineId) return c;
          const r = walk(c);
          if (r) return r;
        }
      }
      return null;
    };
    const el = walk(frag(ydoc));
    if (!el) return;
    cardTransaction(ydoc, () => {
      if (value == null) el.removeAttribute(key);
      else el.setAttribute(key, value);
    });
  }

  /** Insert a new scene (heading + optional synopsis) before another scene or at the end. */
  function insertScene(ydoc: Y.Doc, heading: string, beforeSceneId: string | null, synopsis = ''): string {
    const f = frag(ydoc);
    // marks must be set while building the line: formatting a Y.XmlText that is
    // not yet part of the document has no effect
    const h = revisions.line('scene', heading, revisions.draftOf(ydoc));
    const id = h.getAttribute('id') as string;
    cardTransaction(ydoc, () => {
      let at = f.length;
      if (beforeSceneId) {
        const s = sceneSpan(ydoc, beforeSceneId);
        if (s) at = s[0];
      }
      const draft = revisions.draftOf(ydoc);
      const els = [h, ...(synopsis ? [revisions.line('synopsis', synopsis, draft)] : []), revisions.line('action', '', draft)];
      f.insert(at, els);
    });
    return id;
  }

  function deleteScene(ydoc: Y.Doc, sceneId: string) {
    const f = frag(ydoc);
    cardTransaction(ydoc, () => {
      const span = sceneSpan(ydoc, sceneId);
      if (!span) return;
      const draft = revisions.draftOf(ydoc);
      if (!draft) return void f.delete(span[0], span[1] - span[0]);
      revisions.deleteTracked(f.toArray().slice(span[0], span[1]), draft);
    });
  }

  function insertSection(ydoc: Y.Doc, text: string, level: number, beforeSceneId: string | null) {
    const f = frag(ydoc);
    cardTransaction(ydoc, () => {
      let at = f.length;
      if (beforeSceneId) {
        const s = sceneSpan(ydoc, beforeSceneId);
        if (s) at = s[0];
      }
      const el = revisions.line('section', text, revisions.draftOf(ydoc));
      el.setAttribute('level', level as unknown as string);
      f.insert(at, [el]);
    });
  }

  return {
    sceneLockedByOther,
    unlocked,
    moveScene,
    moveSceneAfter,
    moveSceneToSection,
    moveSceneToSectionEnd,
    moveSceneBeforeSection,
    setSynopsis,
    setHeading,
    setLineAttr,
    insertScene,
    deleteScene,
    insertSection,
  };
}

let current: ReturnType<typeof createSceneMutations>;
export function installSceneMutations(mutations: ReturnType<typeof createSceneMutations>) { current = mutations; }
export function sceneMutations() { return current; }
