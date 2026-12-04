import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { key, productionText, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameDeleted } from '@inkwell/shared/modules/storyboard';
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

describe('qa-sb1c: storyboard entity, view payload, and graph contributor (S26, SB14)', () => {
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

  test('storyboard-frame entity open() and title() handle captions, blanks, whitespace, long text, and malformed refs', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { entityForRef } = await import('../src/core/graph/registry.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...generatedWebModules]);

    const docId = 'doc-sb-1';
    const frameId = 'frame-sb-1';
    const ref = 'storyboard-frame:' + key([docId, frameId]);
    const entity = entityForRef(registry, ref);
    expect(entity?.id).toBe('storyboard.entity');

    const opened: string[] = [];
    const nav: EntityNavigation = {
      openPage: id => { opened.push(id); },
      openDocument: () => {},
      openRecord: () => {},
      revealScene: () => {},
    };
    const node: GraphNode = {
      id: ref,
      recordId: key([docId, frameId]),
      docId,
      kind: 'storyboard-frame',
      label: '1-1.1 Hero beat',
      exists: true,
      tags: [],
      order: 1,
    };
    expect(entity!.open!(node, 'graph', nav)).toBe(true);
    expect(opened).toEqual([ref]);

    // Without a loaded project doc, title falls back to readable label (never raw JSON composite ID).
    expect(entity!.title!(ref, undefined)).toBe('Storyboard frame');

    const project = new Y.Doc();
    try {
      // Blank caption -> fallback.
      expect(entity!.title!(ref, project)).toBe('Storyboard frame');

      // Whitespace-only caption -> fallback.
      const caption = productionText(project, 'frameCaption', docId, frameId);
      caption.insert(0, '   \n\t  ');
      expect(entity!.title!(ref, project)).toBe('Storyboard frame');

      // Normal caption -> collapsed whitespace, capped at 48 chars.
      caption.delete(0, caption.length);
      caption.insert(0, '  Hero   enters\nthe   corridor with a glowing lantern in the rain  ');
      const title = entity!.title!(ref, project);
      expect(title).toBe('Hero enters the corridor with a glowing lantern ');
      expect(title.length).toBeLessThanOrEqual(48);

      // Malformed ref -> safe fallback.
      expect(entity!.title!('storyboard-frame:not-json', project)).toBe('Storyboard frame');
    } finally {
      project.destroy();
    }
  });

  test('storyboard.entity title() does not mutate an empty Y.Doc when reading a nonexistent frame', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { entityForRef } = await import('../src/core/graph/registry.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...generatedWebModules]);

    const ref = 'storyboard-frame:' + key(['doc-missing', 'frame-missing']);
    const entity = entityForRef(registry, ref);
    const project = new Y.Doc();
    try {
      const updates: Uint8Array[] = [];
      project.on('update', (u: Uint8Array) => updates.push(u));
      expect(entity!.title!(ref, project)).toBe('Storyboard frame');
      // Reading a title should not produce a Yjs document update.
      expect(updates.length).toBe(0);
    } finally {
      project.destroy();
    }
  });

  test('storyboard.view parse() sanitizes layout/filters and rejects invalid payloads', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const registry = createWebModules([settingsModule, ...generatedWebModules]);

    const spec = registry.views.list().find(v => v.id === 'storyboard.view');
    expect(spec).toBeDefined();
    expect(() => spec!.parse(null, 1)).toThrow();
    expect(() => spec!.parse({ docId: '' }, 1)).toThrow();
    expect(() => spec!.parse({ docId: 'd1', shotId: '' }, 1)).toThrow();
    expect(() => spec!.parse({ docId: 'd1', frameId: '' }, 1)).toThrow();

    const parsed = spec!.parse({
      docId: 'd1',
      layout: 99,
      followSelection: 'yes',
      filters: { query: 123, scene: null, needsReview: 1, missingImage: true },
    }, 1) as Record<string, unknown>;
    expect(parsed.docId).toBe('d1');
    expect(parsed.layout).toBeUndefined();
    expect(parsed.followSelection).toBe(false);
    expect(parsed.filters).toEqual({ query: '', scene: '', needsReview: false, missingImage: true });
  });

  test('storyboard.graph includes only active frames and links them to their shot and script', async () => {
    const { build: buildShots } = await import('../src/modules/shot-list/graph.js');
    const { build: buildStoryboard } = await import('../src/modules/storyboard/graph.js');
    const { composeGraph } = await import('@inkwell/shared/extensions');

    const project = new Y.Doc();
    try {
      const docId = 'doc-graph-1';
      const script = {
        meta: { title: 'Test', template: 'feature' as const },
        blocks: [
          { kind: 'line' as const, id: 'scene-1', type: 'scene' as const, runs: [{ text: 'INT. LAB - DAY' }] },
          { kind: 'line' as const, id: 'line-1', type: 'action' as const, runs: [{ text: 'A spark flashes.' }] },
        ],
      };
      const shotId = '11111111-1111-4111-8111-111111111111';
      const refId = '22222222-2222-4222-8222-222222222222';
      const genId = '33333333-3333-4333-8333-333333333333';
      writeFields(project, docId, [
        ['shotFields', shotId, 'exists', true],
        ['shotFields', shotId, 'title', 'Lab Master'],
        ['shotFields', shotId, 'sourceSceneId', 'scene-1'],
        ['shotFields', shotId, 'position', 'a0'],
        ['shotFields', shotId, 'anchorGeneration', genId],
        ['shotRefFields', refId, 'exists', true],
        ['shotRefFields', refId, 'shotId', shotId],
        ['shotRefFields', refId, 'generation', genId],
        ['shotRefFields', refId, 'lineId', 'line-1'],
        ['shotRefFields', refId, 'position', 'a0'],
      ]);

      const activeFrameId = createFrame(project, docId, shotId);
      productionText(project, 'frameCaption', docId, activeFrameId).insert(0, 'Spark close-up');
      const deletedFrameId = createFrame(project, docId, shotId);
      setFrameDeleted(project, docId, deletedFrameId, true);

      const sources = shotSources(script);
      const board = projectStoryboard(project, docId, sources);
      expect(board.active.map(f => f.id)).toEqual([activeFrameId]);
      expect(board.recovery.map(f => f.id)).toEqual([deletedFrameId]);

      const documents = [{ id: docId, name: 'Test Script', kind: 'script' as const, script }];
      const baseCore = {
        nodes: [
          { id: 'document:' + docId, kind: 'document', label: 'Test Script', exists: true, tags: [], order: 0 },
          { id: 'scene:' + docId + ':scene-1', kind: 'scene', label: 'INT. LAB - DAY', exists: true, tags: [], order: 1 },
        ],
        edges: [],
      };
      const kinds = { node: () => true, edge: () => true };
      const shotFrag = buildShots({ project, characters: [], locations: [], documents, base: baseCore });
      const withShots = composeGraph([baseCore, shotFrag], kinds);
      const sbFrag = buildStoryboard({ project, characters: [], locations: [], documents, base: withShots });

      expect(sbFrag.nodes.map(n => n.id)).toEqual(['storyboard-frame:' + key([docId, activeFrameId])]);
      expect(sbFrag.nodes[0].label).toBe('1-1.1 Spark close-up');
      expect(sbFrag.edges.map(e => `${e.source}->${e.target}`).sort()).toEqual([
        `storyboard-frame:${key([docId, activeFrameId])}->document:${docId}`,
        `storyboard-frame:${key([docId, activeFrameId])}->shot:${key([docId, shotId])}`,
      ].sort());
    } finally {
      project.destroy();
    }
  });
});
