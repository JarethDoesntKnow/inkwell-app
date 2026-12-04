import {
  isLocalDate, own, plainObject, productionId, productionTextRoot, readOperationMaps, readProductionTextRoot,
} from '@inkwell/shared/kernel';
import type { Doc } from 'yjs';
import { isPosition } from '../../production/positions.js';

export const castKinds = ['principal', 'double', 'stand-in', 'voice', 'other'] as const;
export type CastKind = typeof castKinds[number];
export type ContactPlacement = { parentId: string | null; rank: string };

const text = (limit: number) => (value: unknown) => typeof value === 'string' && value.length <= limit;
const bool = (value: unknown) => typeof value === 'boolean';
const date = (value: unknown) => value === null || isLocalDate(value);
const placement = (parent: (value: unknown) => boolean) => (value: unknown) =>
  plainObject(value) && Object.keys(value).length === 2 && parent(own(value, 'parentId')) && isPosition(own(value, 'rank'));
const dates = { startDate: date, endDate: date };

// A forward uses the destination ID in place of a named field.
const forwards = new Proxy<Record<string, (value: unknown) => boolean>>({}, {
  getOwnPropertyDescriptor(_target, key) {
    if (productionId(key)) return { configurable: true, value: (value: unknown) => value === true };
  },
});
export const internalContactFields = new Set(['publicPhoneApproved', 'publicEmailApproved']);
export const personFieldKeys = [
  'displayName', 'company', 'workPhone', 'workEmail', 'archived', 'allowPublicPhone', 'allowPublicEmail',
] as const;
export const contactsSchema = {
  ctPeople: {
    exists: bool, displayName: text(120), company: text(120), workPhone: text(2000), workEmail: text(2000),
    archived: bool, allowPublicPhone: bool, allowPublicEmail: bool,
    publicPhoneApproved: text(2000), publicEmailApproved: text(2000),
  },
  ctDepartments: { exists: bool, name: text(120), placement: placement(value => value === null) },
  ctCrew: { exists: bool, personId: productionId, departmentId: productionId, job: text(120), placement: placement(productionId), ...dates },
  ctCasting: { exists: bool, personId: productionId, characterId: productionId,
    kind: (value: unknown) => castKinds.includes(value as CastKind), ...dates },
  ctPersonForwards: forwards,
};
export type ContactsMap = keyof typeof contactsSchema;
export const contactsMaps = Object.keys(contactsSchema) as ContactsMap[];
export const readContactsRegisters = (doc: Doc) => readOperationMaps(doc, contactsSchema);
export const contactText = (id: string) => productionTextRoot('contacts', id, 'productionNotes');
export function parseContactText(root: string) {
  const parts = readProductionTextRoot(root);
  return parts?.[0] === 'contacts' && parts[2] === 'productionNotes' ? parts[1] : null;
}
