import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { Replica } from '@inkwell/shared/kernel';
import { addContactRecord, editContacts, projectContacts } from '@inkwell/shared/modules/contacts';

type FakeConn = {
  name: string;
  ydoc: Y.Doc;
  state: 'connecting' | 'syncing' | 'synced' | 'readonly' | 'offline' | 'denied' | 'error';
  readOnly: boolean;
  localLoaded: boolean;
  wasAuthenticated: boolean;
  hasSynced: boolean;
  cachedSync: boolean;
  replacedBy: FakeConn | null;
  provider: { isSynced: boolean; hasUnsyncedChanges: boolean };
  on: (l: () => void) => () => void;
  emit: () => void;
};

let activeConn: FakeConn | null = null;

function makeConn(name: string, doc: Y.Doc): FakeConn {
  const listeners = new Set<() => void>();
  return {
    name,
    ydoc: doc,
    state: 'synced',
    readOnly: false,
    localLoaded: true,
    wasAuthenticated: true,
    hasSynced: true,
    cachedSync: true,
    replacedBy: null,
    provider: { isSynced: true, hasUnsyncedChanges: false },
    on(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    emit() { for (const l of listeners) l(); },
  };
}

const storeState = {
  projectId: 'proj-qa6cc',
  projects: [{ id: 'proj-qa6cc', name: 'QA6CC Project', role: 'owner', locked: false }],
};

vi.mock('../src/lib/store.js', () => {
  const useStore = (selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState;
  useStore.getState = () => storeState;
  return { useStore };
});

vi.mock('../src/kernel/sync/index.js', () => ({
  useDoc: (name: string | null) => (name && activeConn?.name === name ? activeConn : null),
  sourceReady: (conn: FakeConn | null | undefined, cachedOffline = false) =>
    !!conn && !conn.replacedBy && conn.state !== 'denied' && conn.state !== 'error' &&
    (conn.hasSynced || (cachedOffline && conn.localLoaded && conn.state === 'offline')),
}));

vi.mock('../src/lib/api.js', () => ({
  api: vi.fn(async () => ({ callSheets: [] })),
}));

import ContactsView from '../src/modules/contacts/View.js';

const repA: Replica = { writer: 'qa6cc-writer-a', clock: 0 };
const repB: Replica = { writer: 'qa6cc-writer-b', clock: 0 };

function createTwoPeerDocs() {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const sync = () => {
    const upA = Y.encodeStateAsUpdate(docA);
    const upB = Y.encodeStateAsUpdate(docB);
    Y.applyUpdate(docA, upB);
    Y.applyUpdate(docB, upA);
  };
  return { docA, docB, sync };
}

afterEach(() => {
  activeConn = null;
});

describe('qa6cc Fix 6: Contacts UI must never display raw order (placement rank) values', () => {
  it('BUG PROBE (Fix 6): live crew assignment with conflicting department/placement must NOT display raw fractional-index rank values (Position <rank>)', () => {
    const { docA, docB, sync } = createTwoPeerDocs();
    try {
      const personId = addContactRecord(docA, repA, 'ctPeople', { displayName: 'Jordan Vance' });
      const deptA = addContactRecord(docA, repA, 'ctDepartments', { name: 'Camera' });
      const deptB = addContactRecord(docA, repA, 'ctDepartments', { name: 'Lighting' });
      const crewId = addContactRecord(docA, repA, 'ctCrew', { personId, departmentId: deptA, job: 'Operator' });
      sync();

      const rawRankA = 'a0V4xSentinelRankA';
      const rawRankB = 'a0V9zSentinelRankB';
      editContacts(docA, repA, [
        ['ctCrew', crewId, 'departmentId', deptA],
        ['ctCrew', crewId, 'placement', { parentId: deptA, rank: rawRankA }],
      ]);
      editContacts(docB, repB, [
        ['ctCrew', crewId, 'departmentId', deptB],
        ['ctCrew', crewId, 'placement', { parentId: deptB, rank: rawRankB }],
      ]);
      sync();

      activeConn = makeConn('project:proj-qa6cc', docA);
      const html = renderToStaticMarkup(createElement(ContactsView, {
        payload: { ref: personId },
        projectId: 'proj-qa6cc',
        canEdit: true,
        activeTab: true,
      } as never));

      expect(html).toContain('Conflicting department');
      expect(html).toContain('Keep current department:');
      expect(html).toContain('Use department:');

      // Fix 6 requirement: "no raw order values are shown"
      expect(html).not.toContain(rawRankA);
      expect(html).not.toContain(rawRankB);
      expect(html).not.toMatch(/Position\s+a0V/);
    } finally {
      docA.destroy();
      docB.destroy();
    }
  });

  it('BUG PROBE (Fix 6): unavailable (hiddenConflicts) crew assignment must NOT display raw rank values', () => {
    const { docA, docB, sync } = createTwoPeerDocs();
    try {
      const personId = addContactRecord(docA, repA, 'ctPeople', { displayName: 'Removed Crew Person' });
      const deptA = addContactRecord(docA, repA, 'ctDepartments', { name: 'Grip' });
      const deptB = addContactRecord(docA, repA, 'ctDepartments', { name: 'Electric' });
      const crewId = addContactRecord(docA, repA, 'ctCrew', { personId, departmentId: deptA, job: 'Best Boy' });
      sync();

      const rawRankA = 'a1HiddenRankA';
      const rawRankB = 'a2HiddenRankB';
      editContacts(docA, repA, [
        ['ctCrew', crewId, 'exists', false],
        ['ctCrew', crewId, 'departmentId', deptA],
        ['ctCrew', crewId, 'placement', { parentId: deptA, rank: rawRankA }],
      ]);
      editContacts(docB, repB, [
        ['ctCrew', crewId, 'departmentId', deptB],
        ['ctCrew', crewId, 'placement', { parentId: deptB, rank: rawRankB }],
      ]);
      sync();

      const proj = projectContacts(docA);
      expect(proj.hiddenConflicts.some(item => item.map === 'ctCrew' && item.id === crewId)).toBe(true);

      activeConn = makeConn('project:proj-qa6cc', docA);
      const html = renderToStaticMarkup(createElement(ContactsView, {
        payload: {},
        projectId: 'proj-qa6cc',
        canEdit: true,
        activeTab: true,
      } as never));

      expect(html).toContain('Conflicting fields on unavailable records');
      expect(html).toContain('Keep current department:');
      expect(html).not.toContain(rawRankA);
      expect(html).not.toContain(rawRankB);
    } finally {
      docA.destroy();
      docB.destroy();
    }
  });

  it('BUG PROBE (Fix 6): department with conflicting placement must NOT display raw rank values', () => {
    const { docA, docB, sync } = createTwoPeerDocs();
    try {
      const deptId = addContactRecord(docA, repA, 'ctDepartments', { name: 'Art' });
      sync();

      const rawRankA = 'a0DeptRankAlpha';
      const rawRankB = 'a0DeptRankBeta';
      editContacts(docA, repA, [['ctDepartments', deptId, 'placement', { parentId: null, rank: rawRankA }]]);
      editContacts(docB, repB, [['ctDepartments', deptId, 'placement', { parentId: null, rank: rawRankB }]]);
      sync();

      activeConn = makeConn('project:proj-qa6cc', docA);
      const html = renderToStaticMarkup(createElement(ContactsView, {
        payload: {},
        projectId: 'proj-qa6cc',
        canEdit: true,
        activeTab: true,
      } as never));

      expect(html).not.toContain(rawRankA);
      expect(html).not.toContain(rawRankB);
    } finally {
      docA.destroy();
      docB.destroy();
    }
  });
});
