import type { ModuleDefinition } from '@inkwell/shared/extensions';
import type { SharedModules } from '../../extensions/sharedModules.js';
import { contactsMaps, parseContactText, type ContactsMap } from './schema.js';

export const contactsRestoreScope = 'contacts:private-project-archive';
export const module: ModuleDefinition<SharedModules> = {
  id: 'contacts',
  register(api) {
    api.add('contacts', { id: 'contacts', label: 'Contacts' });
    api.projectScopes.add('contacts', { id: 'contacts.scopes',
      scopes: () => (root, key) => (key === null ? parseContactText(root) : contactsMaps.includes(root as ContactsMap)) ? contactsRestoreScope : null,
    });
  },
};

export { castKinds, contactsMaps, contactsSchema, contactText, internalContactFields, parseContactText, personFieldKeys, readContactsRegisters,
  type CastKind, type ContactsMap, type ContactPlacement } from './schema.js';
export { mergedPersonFields, personGroups, previewContactMerge, projectContacts, type Contacts } from './projection.js';
export { addContactRecord, contactFields, departmentOrder, editContacts, mergeContacts, moveDepartment, refreshDepartmentPositions, updateContactAssignment } from './edits.js';
export { collectContacts, duplicateContacts, parseContactsArchive, parseProjectContactsArchive, restoreContactsArchive, type PortableContacts } from './portable.js';
export { contactsCsv, type ContactExport } from './output.js';
export { contactsPdf } from './pdf.js';
