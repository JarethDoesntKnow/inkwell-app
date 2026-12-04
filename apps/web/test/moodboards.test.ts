import { afterEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import {
  addMoodCard, addMoodLink, createMoodBoard, moodText, projectMoodBoards, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';
import { scopeTextHistory } from '../src/kernel/editor/textHistory.js';
import type { DocConnection } from '../src/kernel/sync/index.js';

const storeState = {
  projectId: 'proj-1',
  projects: [
    { id: 'proj-1', role: 'owner' as 'owner' | 'editor' | 'viewer', documents: [] },
    { id: 'proj-2', role: 'viewer' as 'owner' | 'editor' | 'viewer', documents: [] },
  ],
};
const peeked = new Map<string, DocConnection>();

vi.mock('../src/lib/store.js', () => ({
  useStore: Object.assign(
    (selector: (s: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState },
  ),
}));

vi.mock('../src/kernel/sync/index.js', async () => {
  const actual = await vi.importActual<typeof import('../src/kernel/sync/connections.js')>('../src/kernel/sync/connections.js');
  return {
    sourceReady: actual.sourceReady,
    peek: (name: string) => peeked.get(name),
    useDoc: () => null,
  };
});

const { mayEditMood } = await import('../src/modules/moodboards/model.js');
const { history, moodGesture, stepMoodField, target } = await import('../src/modules/moodboards/history.js');
const { formatMoodFieldValue, moodFieldVersion } = await import('../src/modules/moodboards/Inspector.js');
const { build, subscribe, targetForNode } = await import('../src/modules/moodboards/graph.js');

function fakeConn(overrides: Partial<DocConnection> = {}): DocConnection {
  return {
    name: 'project:proj-1',
    ydoc: new Y.Doc(),
    state: 'synced',
    readOnly: false,
    localLoaded: true,
    hasSynced: true,
    cachedSync: true,
    replacedBy: null,
    wasAuthenticated: true,
    ...overrides,
  } as unknown as DocConnection;
}

afterEach(() => {
  storeState.projectId = 'proj-1';
  storeState.projects[0].role = 'owner';
  peeked.clear();
});

describe('Mood Boards connection guards (mayEditMood & history target)', () => {
  test('enforces matching project, role, non-replaced, and sourceReady + cachedSync across offline/connecting', () => {
    const synced = fakeConn();
    expect(mayEditMood(synced)).toBe(true);

    // Offline with cachedSync + localLoaded stays editable across offline <-> connecting ticks
    expect(mayEditMood(fakeConn({ state: 'offline', hasSynced: false, cachedSync: true, localLoaded: true }))).toBe(true);
    expect(mayEditMood(fakeConn({ state: 'connecting', hasSynced: false, cachedSync: true, localLoaded: true }))).toBe(true);

    // Unsynced without cachedSync is blocked
    expect(mayEditMood(fakeConn({ state: 'connecting', hasSynced: false, cachedSync: false }))).toBe(false);
    expect(mayEditMood(fakeConn({ state: 'offline', hasSynced: false, cachedSync: false }))).toBe(false);

    // Wrong project, replaced, readOnly, readonly state, denied, viewer role are all blocked
    expect(mayEditMood(fakeConn({ name: 'project:proj-2' }))).toBe(false);
    expect(mayEditMood(fakeConn({ replacedBy: fakeConn() }))).toBe(false);
    expect(mayEditMood(fakeConn({ readOnly: true }))).toBe(false);
    expect(mayEditMood(fakeConn({ state: 'readonly' }))).toBe(false);
    expect(mayEditMood(fakeConn({ state: 'denied' }))).toBe(false);

    storeState.projects[0].role = 'viewer';
    expect(mayEditMood(synced)).toBe(false);
    storeState.projects[0].role = 'editor';
    expect(mayEditMood(synced)).toBe(true);
  });

  test('history target fails closed when connection is replaced or mismatched', () => {
    const conn = fakeConn();
    peeked.set('project:proj-1', conn);
    const ctx = { projectId: 'proj-1', canEdit: true, payload: {} } as never;
    expect(target(ctx)).not.toBeNull();

    // Wrong connection name stored under key
    peeked.set('project:proj-1', fakeConn({ name: 'project:other' }));
    expect(target(ctx)).toBeNull();

    // Replaced connection
    peeked.set('project:proj-1', fakeConn({ replacedBy: fakeConn() }));
    expect(target(ctx)).toBeNull();
  });
});

describe('Mood Boards pane undo/redo and shared pptext history', () => {
  test('undoes register edits and shared pptext captions in gesture order while keeping panes independent and preserving remote edits', () => {
    const doc = new Y.Doc();
    const peer = new Y.Doc();
    const replica = { writer: 'pane-a', clock: 0 };
    const peerReplica = { writer: 'peer', clock: 0 };
    try {
      const board = createMoodBoard(doc, replica, 'Lookbook');
      const card = addMoodCard(doc, replica, board, 'image', 'Start');
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));

      const paneA = history(doc, 'pane-a');
      const paneB = history(doc, 'pane-b');
      const caption = doc.getText(moodText(card, 'caption'));
      scopeTextHistory(paneA, caption);

      // Step 1: register title edit in pane A
      moodGesture(doc, 'pane-a', origin => {
        updateMoodFields(doc, replica, 'mbCards', card, { title: 'Updated' }, origin);
      }, tupleKey(['mbCards', card, 'title']));

      // Step 2: shared pptext caption edit in pane A
      const captionOrigin = Symbol('caption-edit');
      paneA.addTrackedOrigin(captionOrigin);
      doc.transact(() => caption.insert(0, 'Warm glow'), captionOrigin);
      paneA.removeTrackedOrigin(captionOrigin);
      paneA.stopCapturing();

      // Remote peer edits alt text and appends to caption
      updateMoodFields(peer, peerReplica, 'mbCards', card, { alt: 'Peer alt' });
      peer.getText(moodText(card, 'caption')).insert(0, '[Peer] ');
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');

      // Pane B has nothing to undo
      expect(paneB.canUndo()).toBe(false);
      expect(paneA.canUndo()).toBe(true);

      // First undo in pane A reverts caption insertion while preserving peer text and peer alt
      paneA.undo();
      expect(caption.toString()).toBe('[Peer] ');
      expect(projectMoodBoards(doc).byCard.get(card)?.alt).toBe('Peer alt');

      // Second undo in pane A reverts title to 'Start' while preserving peer alt
      paneA.undo();
      expect(projectMoodBoards(doc).byCard.get(card)?.title).toBe('Start');
      expect(projectMoodBoards(doc).byCard.get(card)?.alt).toBe('Peer alt');

      // Field-scoped redo restores title
      stepMoodField(paneA, tupleKey(['mbCards', card, 'title']), true);
      expect(projectMoodBoards(doc).byCard.get(card)?.title).toBe('Updated');
    } finally {
      doc.destroy();
      peer.destroy();
    }
  });
});

describe('Conflict value formatting and graph integration', () => {
  test('formatMoodFieldValue never leaks raw placement rank strings', () => {
    const formatted = formatMoodFieldValue('placement', { parentId: 'board-123', rank: 'a0V9zSECRET_RANK' });
    expect(formatted).toBe('Order updated');
    expect(formatted).not.toContain('a0V9z');
    expect(formatted).not.toContain('SECRET_RANK');
    expect(formatMoodFieldValue('exists', true)).toBe('Active');
    expect(formatMoodFieldValue('exists', false)).toBe('Deleted');
    expect(formatMoodFieldValue('decorative', true)).toBe('Decorative');
    expect(formatMoodFieldValue('crop', { x: 0.1, y: 0.2, w: 0.5, h: 0.5 })).toContain('50%');
    expect(formatMoodFieldValue('crop', null)).toBe('Full image');
  });

  test('moodFieldVersion detects losing concurrent peer edits as well as winning edits', () => {
    const base = new Y.Doc();
    const peerA = new Y.Doc();
    const peerB = new Y.Doc();
    try {
      const board = createMoodBoard(base, { writer: 'seed', clock: 0 }, 'Look');
      const card = addMoodCard(base, { writer: 'seed', clock: 0 }, board, 'image', 'Initial');
      Y.applyUpdate(peerA, Y.encodeStateAsUpdate(base));
      Y.applyUpdate(peerB, Y.encodeStateAsUpdate(base));

      // peerA writes with higher writer ID so it wins tie-break
      updateMoodFields(peerA, { writer: 'writer-z', clock: 5 }, 'mbCards', card, { title: 'Winner' });
      const beforeMerge = moodFieldVersion(projectMoodBoards(peerA).byCard.get(card)!.fields, 'title');

      // peerB writes concurrently with lower writer ID (loses tie-break, winner stays 'Winner')
      updateMoodFields(peerB, { writer: 'writer-a', clock: 5 }, 'mbCards', card, { title: 'Loser' });
      Y.applyUpdate(peerA, Y.encodeStateAsUpdate(peerB));

      const afterCard = projectMoodBoards(peerA).byCard.get(card)!;
      expect(afterCard.title).toBe('Winner');
      expect(moodFieldVersion(afterCard.fields, 'title')).not.toBe(beforeMerge);
    } finally {
      base.destroy();
      peerA.destroy();
      peerB.destroy();
    }
  });

  test('graph contributor emits board nodes and link edges and subscribes to updates', () => {
    const doc = new Y.Doc();
    const replica = { writer: 'graph', clock: 0 };
    try {
      let notifications = 0;
      const unsubscribe = subscribe(doc, () => { notifications++; });
      const board = createMoodBoard(doc, replica, 'Lighting');
      addMoodLink(doc, replica, board, { kind: 'scene', docId: 'd1', sceneId: 's1' }, 'INT. ROOM');
      addMoodLink(doc, replica, board, { kind: 'character', id: 'c1' }, 'MIA');
      addMoodLink(doc, replica, board, { kind: 'location', id: 'l1' }, 'STREET');
      expect(notifications).toBeGreaterThan(0);
      unsubscribe();

      const built = build({
        project: doc,
        base: {
          nodes: [
            { id: 'scene:d1:s1', kind: 'scene', docId: 'd1', recordId: 's1' },
            { id: 'character:c1', kind: 'character', recordId: 'c1' },
            { id: 'location:l1', kind: 'location', recordId: 'l1' },
          ],
          edges: [],
        },
      } as never);
      expect(built.nodes.some(n => n.kind === 'mood-board' && n.recordId === board)).toBe(true);
      expect(built.edges.filter(e => e.kind === 'moodboards.link')).toHaveLength(3);

      expect(targetForNode({ kind: 'scene', docId: 'd1', recordId: 's1' } as never)).toEqual({ kind: 'scene', docId: 'd1', sceneId: 's1' });
      expect(targetForNode({ kind: 'character', recordId: 'c1' } as never)).toEqual({ kind: 'character', id: 'c1' });
      expect(targetForNode({ kind: 'location', recordId: 'l1' } as never)).toEqual({ kind: 'location', id: 'l1' });
    } finally {
      doc.destroy();
    }
  });
});
