import { jsonText } from './safeJson.js';
import * as Y from 'yjs';

// Null is an editor schema default.
const scalar = (v: unknown) => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
// Keys that set or shadow a prototype when Yjs builds an attribute object; no editor attribute or mark uses them.
const attributes: Record<string, ReadonlySet<string>> = {
  line: new Set(['id', 'type', 'sceneNumber', 'omitted', 'color', 'level', 'ml', 'mr', 'lockedBy', 'revLine', 'revType', 'revOmit']),
  columns: new Set(['id', 'variant']),
  column: new Set(),
};
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** An element's attribute names, read from its own storage: `getAttributes()` builds a plain object, where `__proto__` sets the prototype. */
export function attributeKeys(node: Y.XmlElement): string[] {
  return [...node._map].filter(([, item]) => !item.deleted).map(([key]) => key);
}

/** Every formatting key used in a text, read from its own items (the same `__proto__` problem as attributes). */
function formatKeys(text: Y.XmlText): Set<string> {
  const keys = new Set<string>();
  for (let item = text._start; item; item = item.right) if (!item.deleted && item.content instanceof Y.ContentFormat && item.content.value !== null) keys.add(item.content.key);
  return keys;
}

export function guardScript(doc: Y.Doc) {
  const stack: (Y.XmlFragment | Y.XmlElement)[] = [doc.getXmlFragment('prosemirror')];
  while (stack.length) {
    const parent = stack.pop()!;
    for (const node of [...parent.toArray()]) {
      const allowed = parent instanceof Y.XmlElement ? parent.nodeName === 'columns' ? ['column'] : parent.nodeName === 'column' ? ['line'] : [] : ['line', 'columns'];
      if (node instanceof Y.XmlElement && allowed.includes(node.nodeName)) {
        for (const key of attributeKeys(node)) if (!attributes[node.nodeName]?.has(key) || UNSAFE_KEYS.has(key) || !scalar(node.getAttribute(key))) node.removeAttribute(key);
        stack.push(node);
      } else if (node instanceof Y.XmlText && parent instanceof Y.XmlElement && parent.nodeName === 'line') {
        for (const key of formatKeys(node)) if (UNSAFE_KEYS.has(key)) node.format(0, node.length, { [key]: null });
        let offset = 0;
        for (const run of node.toDelta()) {
          const length = typeof run.insert === 'string' ? run.insert.length : 1;
          if (typeof run.insert !== 'string') { node.delete(offset, length); continue; }
          for (const [key, value] of Object.entries(run.attributes || {})) {
            const name = key.replace(/--.*$/, '');
            const valid = ['bold', 'italic', 'underline'].includes(name)
              ? plain(value) && Object.keys(value).length === 0
              : ['tag', 'rev', 'del'].includes(name) && plain(value) && Object.values(value).every(scalar);
            if (!valid) node.format(offset, length, { [key]: null });
          }
          offset += length;
        }
      } else parent.delete(parent.toArray().indexOf(node), 1);
    }
  }
}

type PlainNode = { text: ReturnType<Y.XmlText['toDelta']> } | { name: string; attributes: Record<string, string | undefined>; children: PlainNode[] };
function serialize(node: Y.XmlElement | Y.XmlText): PlainNode {
  // The guard has already removed shared types and arbitrary objects.
  if (node instanceof Y.XmlText) return { text: JSON.parse(jsonText(node.toDelta())) };
  return { name: node.nodeName, attributes: { ...node.getAttributes() }, children: serializeChildren(node) };
}
function serializeChildren(node: Y.XmlFragment | Y.XmlElement): PlainNode[] {
  return node.toArray().filter((n): n is Y.XmlElement | Y.XmlText => n instanceof Y.XmlElement || n instanceof Y.XmlText).map(serialize);
}
function materialize(saved: PlainNode): Y.XmlElement | Y.XmlText {
  if ('text' in saved) { const text = new Y.XmlText(); text.applyDelta(saved.text); return text; }
  const node = new Y.XmlElement(saved.name);
  for (const [key, value] of Object.entries(saved.attributes)) if (value !== undefined) node.setAttribute(key, value);
  node.insert(0, saved.children.map(materialize));
  return node;
}
const content = (node: Y.XmlElement) => jsonText(serializeChildren(node));

const repairOrigin = Symbol('line-lock-repair');
interface Snapshot { node: Y.XmlElement; parent: Y.XmlFragment | Y.XmlElement; index: number; owner: string; attributes: Record<string, string | undefined>; ancestors: { parent: Y.XmlFragment | Y.XmlElement; index: number }[]; content: string; children: PlainNode[] }

/** Validate script structure before recording or restoring protected lines. */
export class LineLocks {
  private locked = new Map<Y.XmlElement, Snapshot>();
  private good: PlainNode[] = [];
  private repairing = false;
  private touched = new Set<Y.XmlElement>();
  /**
   * `mayRelease(holder, userId)`: whether a user other than the holder may change a locked line
   * (the project owner or an admin, when the holder is no longer a member).
   */
  constructor(private doc: Y.Doc, private options: { mayRelease?: (holder: string, userId: string) => boolean } = {}) {
    this.enforce(undefined, true);
  }
  private mayRelease(holder: string, userId: string) {
    try { return !!this.options.mayRelease?.(holder, userId); } catch (error) { console.error('lock release check failed', error); return false; }
  }
  private reachable(node: Y.XmlFragment | Y.XmlElement): boolean {
    let current: Y.XmlFragment | Y.XmlElement = node;
    while (current instanceof Y.XmlElement) {
      if (current._item?.deleted || !current.parent) return false;
      current = current.parent as Y.XmlFragment | Y.XmlElement;
    }
    return current === this.doc.getXmlFragment('prosemirror');
  }
  enforce(userId?: string, system = false) {
    if (this.repairing) return;
    this.repairing = true;
    try {
      this.repair(userId, system);
      this.good = serializeChildren(this.doc.getXmlFragment('prosemirror'));
    } catch (error) {
      console.error('script repair failed; restoring last valid script', error);
      try { this.doc.transact(() => {
        const root = this.doc.getXmlFragment('prosemirror');
        root.delete(0, root.length);
        root.insert(0, this.good.map(materialize));
      }, repairOrigin); } catch (recoveryError) { console.error('script fallback failed', recoveryError); }
      this.locked.clear();
      this.touched.clear();
      try { this.repair(undefined, true); } catch (error) { console.error('script recovery failed', error); }
    } finally { this.repairing = false; }
  }
  /**
   * An orphaned lock's release changes the lock and nothing else: the line is
   * still where it was, unlocked, with the same content and marks and every
   * other attribute (id included) exactly as locked.
   */
  private releasedOnly(node: Y.XmlElement, saved: Snapshot) {
    if (!this.reachable(node) || node.getAttribute('lockedBy') || node.parent !== saved.parent) return false;
    if (saved.parent.toArray().indexOf(node) !== saved.index || content(node) !== saved.content) return false;
    const others = (attrs: Record<string, unknown>) => jsonText(Object.keys(attrs).filter((k) => k !== 'lockedBy' && attrs[k] !== undefined).sort().map((k) => [k, attrs[k]]));
    return others(node.getAttributes()) === others(saved.attributes);
  }
  private repair(userId?: string, system = false) {
    this.doc.transact(() => {
      guardScript(this.doc);
      const root = this.doc.getXmlFragment('prosemirror');
      const visit = (parent: Y.XmlFragment | Y.XmlElement, fn: (node: Y.XmlElement, parent: Y.XmlFragment | Y.XmlElement) => void) => {
        for (const node of [...parent.toArray()]) if (node instanceof Y.XmlElement) { fn(node, parent); if (this.reachable(node)) visit(node, fn); }
      };
      visit(root, node => { if (node.nodeName === 'line') this.touched.add(node); });
      for (const [node, saved] of this.locked) {
        // A protected identity belongs to its original even while that node is reachable.
        const refused = !system && saved.owner !== userId && !(userId && this.mayRelease(saved.owner, userId) && this.releasedOnly(node, saved));
        if (this.reachable(node) || refused) visit(root, (candidate, parent) => {
          if (candidate !== node && saved.attributes.id && candidate.getAttribute('id') === saved.attributes.id) parent.delete(parent.toArray().indexOf(candidate), 1);
        });
        if (refused) {
          if (this.reachable(node)) {
            if (content(node) !== saved.content) {
              node.delete(0, node.length);
              node.insert(0, saved.children.map(materialize));
            }
            for (const key of attributeKeys(node)) if (!Object.hasOwn(saved.attributes, key)) node.removeAttribute(key);
            for (const [key, value] of Object.entries(saved.attributes)) { if (value !== undefined && jsonText(node.getAttribute(key)) !== jsonText(value)) node.setAttribute(key, value); }
          } else {
            const restored = new Y.XmlElement('line');
            for (const [key, value] of Object.entries(saved.attributes)) { if (value !== undefined) restored.setAttribute(key, value); }
            restored.setAttribute('lockedBy', saved.owner);
            restored.insert(0, saved.children.map(materialize));
            const place = saved.ancestors.find(({ parent }) => this.reachable(parent) && (!(parent instanceof Y.XmlElement) || parent.nodeName === 'column'))!;
            place.parent.insert(Math.min(place.index, place.parent.length), [restored]);
            this.locked.delete(node);
            this.touched.add(restored);
          }
        }
        this.touched.add(node);
      }
      const ids = new Set<string>();
      visit(root, node => {
        const id = node.getAttribute('id');
        if (typeof id !== 'string' || !id) return;
        if (ids.has(id)) node.setAttribute('id', crypto.randomUUID());
        ids.add(node.getAttribute('id')!);
      });
      for (const node of this.touched) {
        const owner = node.getAttribute('lockedBy');
        if (typeof owner === 'string' && owner && this.reachable(node)) {
          const parent = node.parent as Y.XmlFragment | Y.XmlElement;
          const ancestors: Snapshot['ancestors'] = [];
          let child: Y.XmlElement = node;
          let container = parent;
          while (true) {
            ancestors.push({ parent: container, index: container.toArray().indexOf(child) });
            if (!(container instanceof Y.XmlElement)) break;
            child = container;
            container = container.parent as Y.XmlFragment | Y.XmlElement;
          }
          this.locked.set(node, { node, parent, attributes: { ...node.getAttributes() }, ancestors, index: parent.toArray().indexOf(node), owner, content: content(node), children: serializeChildren(node) });
        } else this.locked.delete(node);
      }
      this.touched.clear();
    }, repairOrigin);
  }
}
