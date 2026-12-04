import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createCallSheet } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { key, writeFields } from '@inkwell/shared/modules/shot-list';
import type { GraphNode } from '@inkwell/shared/extensions';
import type { EntityNavigation } from '../src/core/graph/contracts.js';

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

describe('entity registry completeness (S26)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', { innerWidth: 1440, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal('localStorage', makeStorage());
    vi.stubGlobal('location', { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' });
    vi.stubGlobal('document', { activeElement: null, body: {}, querySelector: () => null, querySelectorAll: () => [] });
    vi.stubGlobal('navigator', { platform: 'Linux', onLine: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('every registered graph kind has an entity with both open() and title()', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { entityFor } = await import('../src/core/graph/registry.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...generatedWebModules]);

    const graphKinds = registry.graphKinds.list();
    expect(graphKinds.length).toBeGreaterThan(0);
    for (const kind of graphKinds) {
      const entity = entityFor(registry, kind.alias ?? kind.id);
      expect(entity, `graph kind "${kind.id}" (${kind.alias}) is missing a registered entity`).toBeDefined();
      expect(typeof entity!.open, `entity "${entity!.id}" must define open()`).toBe('function');
      expect(typeof entity!.title, `entity "${entity!.id}" must define title()`).toBe('function');
    }
    for (const entity of registry.entities.list()) {
      expect(typeof entity.open, `entity "${entity.id}" must define open()`).toBe('function');
      expect(typeof entity.title, `entity "${entity.id}" must define title()`).toBe('function');
    }
  });

  test('registered graph builders link a call sheet to its shoot day', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { graphKinds } = await import('../src/core/graph/registry.js');
    const { buildGraphSnapshot } = await import('../src/core/graph/snapshot.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...webModules]);
    const builders = await Promise.all(registry.graphContributors.list().map(entry => entry.load()));
    const project = new Y.Doc(), replica = { writer: 'graph test', clock: 0 };
    try {
      const schedule = createSchedule(project, replica, 'Schedule', []);
      const day = createShootDay(project, replica, schedule, 'Shoot day', 'UTC');
      const sheetId = createCallSheet(project, replica, projectSchedule(project).days[0]);
      const graph = buildGraphSnapshot({ project, documents: [], characters: [], locations: [] }, builders, graphKinds(registry));
      expect(graph.edges).toContainEqual(expect.objectContaining({
        source: 'call-sheet:' + sheetId, target: 'shoot-day:' + day, kind: 'call-sheet-source',
      }));
    } finally { project.destroy(); }
  });

  test('shot entity opens its entity page from the graph and produces a human-readable tab title', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { entityForRef } = await import('../src/core/graph/registry.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...generatedWebModules]);

    const docId = 'doc-123';
    const shotId = 'shot-456';
    const ref = 'shot:' + key([docId, shotId]);
    const entity = entityForRef(registry, ref);
    expect(entity?.id).toBe('shot-list.entity');

    const opened: string[] = [];
    const nav: EntityNavigation = {
      openPage: id => { opened.push(id); },
      openDocument: () => {},
      openRecord: () => {},
      revealScene: () => {},
    };
    const node: GraphNode = {
      id: ref,
      recordId: key([docId, shotId]),
      docId,
      kind: 'shot',
      label: '1-1 Graph master',
      exists: true,
      tags: [],
      order: 0,
    };
    expect(entity!.open!(node, 'graph', nav)).toBe(true);
    expect(opened).toEqual([ref]);

    // Without a loaded project doc, title() falls back to "Shot", never raw JSON IDs.
    expect(entity!.title!(ref, undefined)).toBe('Shot');

    // With a project doc containing the shot's title, title() returns the human-readable title.
    const project = new Y.Doc();
    try {
      writeFields(project, docId, [
        ['shotFields', shotId, 'exists', true],
        ['shotFields', shotId, 'title', 'Readable tab'],
      ]);
      expect(entity!.title!(ref, project)).toBe('Readable tab');

      // An untitled shot falls back to "Shot", never raw JSON composite IDs.
      writeFields(project, docId, [['shotFields', shotId, 'title', '   ']]);
      expect(entity!.title!(ref, project)).toBe('Shot');
    } finally {
      project.destroy();
    }
  });
});
