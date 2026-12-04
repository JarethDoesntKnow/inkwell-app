import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addContactRecord, projectContacts } from '@inkwell/shared/modules/contacts';
import { sourceReady, type DocConnection, type SyncState } from '../src/kernel/sync/connections.js';

const storeState = {
  projectId: 'p1',
  projects: [{ id: 'p1', role: 'owner' as 'owner' | 'editor' | 'viewer' }],
};

vi.mock('../src/lib/store.js', () => ({
  useStore: Object.assign(
    (selector?: (s: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));

vi.mock('../src/modules/contacts/Dialog.js', () => ({
  ContactDialog: ({ title, children }: { title: string; children?: unknown }) =>
    createElement('div', { role: 'dialog', 'aria-label': title }, children as never),
}));

vi.mock('../src/lib/api.js', () => ({
  api: vi.fn(async () => ({ count: 0, releases: [] })),
}));

const { mayEditContacts } = await import('../src/modules/contacts/model.js');
const { AssignmentForm, DepartmentForm, PersonForm } = await import('../src/modules/contacts/Forms.js');
const { default: Permission } = await import('../src/modules/contacts/Permission.js');

const states: readonly SyncState[] = ['connecting', 'offline', 'syncing', 'synced', 'readonly', 'denied', 'error'];

function fakeConn(opts: {
  hasSynced: boolean;
  cachedSync: boolean;
  localLoaded: boolean;
  state: SyncState;
  replaced: boolean;
  wasAuthenticated?: boolean;
  readOnly?: boolean;
}): DocConnection {
  return {
    name: 'project:p1',
    state: opts.state,
    readOnly: opts.readOnly ?? opts.state === 'readonly',
    localLoaded: opts.localLoaded,
    wasAuthenticated: opts.wasAuthenticated ?? false,
    hasSynced: opts.hasSynced,
    cachedSync: opts.cachedSync,
    replacedBy: opts.replaced ? ({} as DocConnection) : null,
  } as unknown as DocConnection;
}

describe('sourceReady and mayEditContacts readiness truth table', () => {
  test('null and undefined connections are never ready or editable', () => {
    expect(sourceReady(null, false)).toBe(false);
    expect(sourceReady(null, true)).toBe(false);
    expect(sourceReady(undefined, false)).toBe(false);
    expect(sourceReady(undefined, true)).toBe(false);
    expect(mayEditContacts(null)).toBe(false);
  });

  const rows: {
    hasSynced: boolean;
    cachedSync: boolean;
    localLoaded: boolean;
    state: SyncState;
    replaced: boolean;
    expectedStrict: boolean;
    expectedCachedOffline: boolean;
    expectedEditable: boolean;
  }[] = [];

  for (const replaced of [false, true]) {
    for (const hasSynced of [false, true]) {
      for (const cachedSync of [false, true]) {
        for (const localLoaded of [false, true]) {
          for (const state of states) {
            const terminal = replaced || state === 'denied' || state === 'error';
            const expectedStrict = !terminal && hasSynced;
            const offlineCached = cachedSync && localLoaded && (state === 'offline' || state === 'connecting');
            const expectedCachedOffline = !terminal && (hasSynced || offlineCached);
            const expectedEditable = expectedCachedOffline && state !== 'readonly';
            rows.push({
              hasSynced,
              cachedSync,
              localLoaded,
              state,
              replaced,
              expectedStrict,
              expectedCachedOffline,
              expectedEditable,
            });
          }
        }
      }
    }
  }

  test.each(rows)(
    'replaced=$replaced hasSynced=$hasSynced cachedSync=$cachedSync localLoaded=$localLoaded state=$state => strict=$expectedStrict cachedOffline=$expectedCachedOffline editable=$expectedEditable',
    ({ hasSynced, cachedSync, localLoaded, state, replaced, expectedStrict, expectedCachedOffline, expectedEditable }) => {
      for (const wasAuthenticated of [false, true]) {
        const conn = fakeConn({ hasSynced, cachedSync, localLoaded, state, replaced, wasAuthenticated });
        expect(sourceReady(conn, false)).toBe(expectedStrict);
        expect(sourceReady(conn, true)).toBe(expectedCachedOffline);
        expect(mayEditContacts(conn)).toBe(expectedEditable);

        // Invariant 1: never editable on a generation with neither hasSynced nor cachedSync
        if (!hasSynced && !cachedSync) {
          expect(sourceReady(conn, true)).toBe(false);
          expect(mayEditContacts(conn)).toBe(false);
        }

        // Invariant 2: once a generation has cachedSync and localLoaded, stays editable offline through reconnect attempts
        if (!replaced && cachedSync && localLoaded && (state === 'offline' || state === 'connecting')) {
          expect(sourceReady(conn, true)).toBe(true);
          expect(mayEditContacts(conn)).toBe(true);
        }
      }
    },
  );
});

describe('Contacts dialogs stay mounted and inert when editability is transiently blocked', () => {
  test('PersonForm, DepartmentForm, AssignmentForm, and Permission render aria-disabled and alert without unmounting', () => {
    const doc = new Y.Doc();
    try {
      const personId = addContactRecord(doc, { writer: 'w', clock: 0 }, 'ctPeople', { displayName: 'Alex' });
      const deptId = addContactRecord(doc, { writer: 'w', clock: 1 }, 'ctDepartments', { name: 'Sound' });
      const dir = projectContacts(doc);
      const reason = 'Contacts are still syncing. Wait for sync to finish before editing.';

      const personHtml = renderToStaticMarkup(createElement(PersonForm, {
        name: 'Typed Draft Name',
        blockedReason: reason,
        close: () => {},
        save: () => true,
      }));
      expect(personHtml).toContain('Typed Draft Name');
      expect(personHtml).toContain(reason);
      expect(personHtml).toContain('aria-disabled="true"');

      const deptHtml = renderToStaticMarkup(createElement(DepartmentForm, {
        blockedReason: reason,
        close: () => {},
        save: () => true,
      }));
      expect(deptHtml).toContain(reason);
      expect(deptHtml).toContain('aria-disabled="true"');

      const assignHtml = renderToStaticMarkup(createElement(AssignmentForm, {
        directory: dir,
        kind: 'crew',
        personId,
        characterId: deptId,
        blockedReason: reason,
        close: () => {},
        save: () => true,
      }));
      expect(assignHtml).toContain(reason);
      expect(assignHtml).toContain('aria-disabled="true"');

      const permHtml = renderToStaticMarkup(createElement(Permission, {
        projectId: 'p1',
        allow: true,
        field: 'phone',
        stale: false,
        blockedReason: reason,
        close: () => {},
        confirm: () => {},
      }));
      expect(permHtml).toContain(reason);
      expect(permHtml).toContain('aria-disabled="true"');
    } finally {
      doc.destroy();
    }
  });
});
