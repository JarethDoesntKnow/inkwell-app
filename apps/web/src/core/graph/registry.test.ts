import { expect, it } from 'vitest';
import { createWebModules } from '../modules/registry.js';
import { entityFor, entityForRef } from './registry.js';

it('resolves entity descriptors through canonical kinds and saved references', () => {
  const registry = createWebModules([{ id: 'fixture', register(api) {
    api.graphKinds.add({ id: 'fixture.resource', alias: 'resource', label: 'Resources', singular: 'Resource',
      color: '#123456', show: true, linkOrder: 10 });
    api.entities.add({ id: 'fixture.entity', nodeKind: 'resource', title: ref => ref });
  } }]);
  const entity = registry.entities.get('fixture.entity');
  expect(entityFor(registry, 'fixture.resource')).toBe(entity);
  expect(entityForRef(registry, 'resource:stored-id')).toBe(entity);
  expect(entityForRef(registry, 'missing:stored-id')).toBeUndefined();
  expect(entityForRef(registry, 'scene:d:l')?.loadHistory).toBeUndefined();
});

it('rejects unknown and multiply registered entity kinds', () => {
  const create = (kinds: string[]) => createWebModules([{ id: 'fixture', register(api) {
    kinds.forEach((nodeKind, index) => api.entities.add({ id: `fixture.entity-${index}`, nodeKind }));
  } }]);
  expect(() => create(['missing'])).toThrow('unknown node kind');
  expect(() => create(['core.scene'])).toThrow('duplicate entity for core.scene');
});
