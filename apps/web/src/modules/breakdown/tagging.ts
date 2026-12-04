/**
 * Tagging script text as breakdown elements, right in the editor.
 *
 * A tag is a mark on the text that points at a tag definition in the script.
 * The breakdown tagger keeps one definition per element (category + name), so
 * tagging "the umbrella" in one scene and "her umbrella" in another as the
 * prop "Red umbrella" links both scenes to the same element record.
 */
import type { EditorView } from 'prosemirror-view';
import type * as Y from 'yjs';
import { scriptWithElementNames, elementResolver, createElement, ALIAS_KEY, dropForwards, freeElementName, BREAKDOWN_CATEGORIES, MAX_ELEMENT_NAME, categoryOf, elementKey, elementName, ensureEntity, tagElement } from '@inkwell/shared/modules/breakdown';
import { newId, screenplaySchema as schema, type TagDef } from '@inkwell/shared/kernel';
import { readMeta } from '@inkwell/shared/kernel';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';

export interface TagTarget {
  from: number;
  to: number;
  text: string;
}

/** The text a tag would cover: the selection without its outer white space, kept inside lines. */
export function tagTarget(view: EditorView): TagTarget | null {
  const { from, to, empty } = view.state.selection;
  if (empty) return null;
  let a = -1;
  let b = -1;
  view.state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) return;
    if (node.marks.some((m) => m.type === schema.marks.del)) return;
    const s = Math.max(from, pos);
    const e = Math.min(to, pos + node.nodeSize);
    const t = node.text.slice(s - pos, e - pos);
    const lead = t.length - t.trimStart().length;
    const trail = t.length - t.trimEnd().length;
    if (lead === t.length) return;
    if (a < 0) a = s + lead;
    b = e - trail;
  });
  if (a < 0 || b <= a) return null;
  const text = view.state.doc.textBetween(a, b, ' ').replace(/\s+/g, ' ').trim();
  return text ? { from: a, to: b, text } : null;
}

/** A sensible element name for the selected words. */
export function suggestName(category: string, text: string): string {
  const t = text.replace(/\s+/g, ' ').trim().replace(/^[\s"'“”‘’(]+|[\s"'“”‘’).,;:!?]+$/g, '').slice(0, MAX_ELEMENT_NAME);
  const c = categoryOf(category);
  if (c === 'cast' || c === 'locations') return t.toUpperCase();
  // lower-case words read as a name once capitalised; anything else is left as written
  return t && t === t.toLowerCase() ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/** The definition that stands for an element in this script, if it has one. */
export function findElementTag(tags: TagDef[], category: string, name: string): TagDef | undefined {
  const c = categoryOf(category);
  const key = elementKey(c, elementName(c, name));
  return tags.find((t) => (t.element || c !== 'cast') && categoryOf(t.category) === c && elementKey(c, tagElement(t, '').name) === key);
}

/**
 * The definition new words tagged as `name` join: the one standing for that
 * live element in this script, or a new one (defined once its marks are in).
 * A definition whose element was deleted keeps its old marks, detached, and is
 * never reused: the words get a live element, created if there is none.
 */
export function elementTagFor(script: Y.Doc, project: Y.Doc | null, category: string, name: string): { tag: TagDef; created: boolean } {
  const c = categoryOf(category);
  const cat = BREAKDOWN_CATEGORIES.find((x) => x.id === c)!;
  const tags = readMeta(script).tags || [];
  let usable = tags;
  if (project) {
    const res = elementResolver(project);
    usable = (scriptWithElementNames(project, { meta: { template: 'feature', tags }, blocks: [] }).meta.tags || []).filter((t) => !t.elementId || Object.hasOwn(res.all, t.elementId));
  }
  const found = findElementTag(usable, c, name);
  return found ? { tag: found, created: false } : { tag: { id: newId('tag'), name, color: cat.color, category: cat.label, element: true }, created: true };
}

export type TagResult = { ok: true; tag: TagDef; nodeId: string | null; created: boolean } | { ok: false; error: string };

/**
 * Tag the selection as `name` in `category`. Creates the tag definition and
 * the entity record when they are missing; tagging the same text twice with
 * the same element changes nothing.
 */
export function tagSelectionAs(view: EditorView, script: Y.Doc, project: Y.Doc | null, category: string, rawName: string): TagResult {
  const c = categoryOf(category);
  const name = elementName(c, rawName).slice(0, MAX_ELEMENT_NAME);
  if (!name) return { ok: false, error: 'Give the element a name.' };
  const target = tagTarget(view);
  if (!target) return { ok: false, error: 'Select the words to tag first.' };
  // a new tag is only defined once its marks are in (a locked line refuses them)
  const { tag, created } = elementTagFor(script, project, c, name);
  // marks only go on the text that is still in the script (not on struck revisions)
  const tr = view.state.tr;
  const mark = schema.marks.tag.create({ id: tag.id });
  view.state.doc.nodesBetween(target.from, target.to, (node, pos) => {
    if (!node.isText || node.marks.some((m) => m.type === schema.marks.del)) return;
    tr.addMark(Math.max(target.from, pos), Math.min(target.to, pos + node.nodeSize), mark);
  });
  if (!tr.docChanged) {
    if (created) defineTag(script, project, tag);
    return { ok: true, tag, nodeId: project ? ensureEntity(project, c, name) : null, created };
  }
  view.dispatch(tr.setMeta('noTrack', true));
  let applied = false;
  view.state.doc.nodesBetween(target.from, target.to, (node) => {
    if (node.isText && node.marks.some((m) => m.type === schema.marks.tag && m.attrs.id === tag.id)) applied = true;
  });
  if (!applied) return { ok: false, error: 'This text can’t be tagged right now (the line may be locked by a collaborator).' };
  if (created) defineTag(script, project, tag);
  return { ok: true, tag, nodeId: project ? ensureEntity(project, c, name) : null, created };
}

/**
 * Define a new element tag. Someone who knowingly tags a name an element was
 * renamed from means a new element of that name, so the forward is dropped.
 */
export function defineTag(script: Y.Doc, project: Y.Doc | null, tag: TagDef) {
  const c = categoryOf(tag.category);
  const key = elementKey(c, elementName(c, tag.name));
  if (project && c !== 'cast' && c !== 'locations') tag.elementId = createElement(project, c, tag.name);
  script.transact(() => {
    setTagDef(script, tag);
    dropForwards(script.getMap<unknown>('meta'), ALIAS_KEY, key);
  });
  if (project) freeElementName(project, key);
}

export interface TagAt {
  id: string;
  from: number;
  to: number;
}

/** Tags under the caret (or touching the selection), each with the full range it covers there. */
export function tagsAt(view: EditorView, selection = view.state.selection): TagAt[] {
  const { from, to, $from } = selection;
  const ids = new Set<string>();
  const collect = (marks: readonly { type: unknown; attrs: Record<string, unknown> }[]) => {
    for (const m of marks) if (m.type === schema.marks.tag) ids.add(String(m.attrs.id));
  };
  if (from === to) {
    collect($from.marks());
    const after = $from.nodeAfter;
    if (after?.isText) collect(after.marks);
  } else
    view.state.doc.nodesBetween(from, to, (n) => {
      if (n.isText) collect(n.marks);
    });
  const out: TagAt[] = [];
  for (const id of ids) {
    // widen to the whole tagged phrase(s) the selection touches
    let a = -1;
    let b = -1;
    view.state.doc.nodesBetween(Math.max(0, $from.start()), Math.min(view.state.doc.content.size, selection.$to.end()), (node, pos) => {
      if (!node.isTextblock) return true;
      let s = -1;
      let e = -1;
      const flush = () => {
        if (s >= 0 && e >= from && s <= to) {
          if (a < 0 || s < a) a = s;
          if (e > b) b = e;
        }
        s = e = -1;
      };
      node.forEach((child, offset) => {
        const at = pos + 1 + offset;
        if (child.isText && child.marks.some((m) => m.type === schema.marks.tag && m.attrs.id === id)) {
          if (s < 0) s = at;
          e = at + child.nodeSize;
        } else flush();
      });
      flush();
      return false;
    });
    if (a >= 0) out.push({ id, from: a, to: b });
  }
  return out;
}

/** Remove one tag from a range of the script. */
export function removeTag(view: EditorView, tagId: string, from: number, to: number) {
  if (to <= from) return;
  view.dispatch(view.state.tr.removeMark(from, to, schema.marks.tag.create({ id: tagId })).setMeta('noTrack', true));
}
