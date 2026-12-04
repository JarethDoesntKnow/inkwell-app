import type { ModuleDefinition, ModuleDescriptor, Registry } from '../../src/extensions/index.js';
export const fixture: ModuleDefinition<Registry<ModuleDescriptor>> = {
  id: 'fixture', register(api) { api.add('fixture', { id: 'fixture.view', label: 'Fixture' }); },
};
