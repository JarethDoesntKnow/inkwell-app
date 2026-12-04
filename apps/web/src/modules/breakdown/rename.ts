import type * as Y from 'yjs';
import { breakdownEdit } from './history.js';
import { MAX_ELEMENT_NAME, categoryOf, elementKey, elementName, moveElement, readElementRecords, readSceneRecords, resolveElement, tagElement } from '@inkwell/shared/modules/breakdown';
import { readMeta } from '@inkwell/shared/kernel';

export function storedElementName(key: string, rawName: string): string {
  return elementName(categoryOf(key.slice(0, key.indexOf(':'))), rawName).slice(0, MAX_ELEMENT_NAME).trim();
}
export function renameElement(project: Y.Doc, scripts: Y.Doc[], key: string, rawName: string): string | null {
  const record = resolveElement(project, key);
  const category = record?.category ?? categoryOf(key.slice(0, key.indexOf(':')));
  const name = storedElementName(category + ':', rawName);
  if (!name) return 'Give the element a name.';
  const next = elementKey(category, name);
  const same = (k: string) => (resolveElement(project, k)?.id ?? k) === (record?.id ?? key);
  const clash = Object.entries(readElementRecords(project)).some(([k, r]) => k === next && r.id !== record?.id)
    || scripts.some(y => (readMeta(y).tags || []).some(t => elementKey(categoryOf(t.category), tagElement(t, '').name) === next && !same(t.elementId || next)))
    || [...new Set([...project.getMap('breakdown').keys()].map(k => k.split('|')[0]))].some(doc => Object.values(readSceneRecords(project, doc)).some(r => r.items.some(i => elementKey(i.category, i.name) === next && !same(i.elementId || next))));
  if (clash) return '“' + name + '” already exists in this category.';
  breakdownEdit(project, () => moveElement(project, record?.id ?? key, { key: next, name, category }));
  return null;
}
