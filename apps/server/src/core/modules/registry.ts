import { bootModules, createRegistry } from '@inkwell/shared/extensions';
import type { ServerServices, ServerModule, ServerRegistries } from './api.js';

export function createServerModules(entries: readonly ServerModule[], services: ServerServices): ServerRegistries {
  return bootModules(entries, (): ServerRegistries => ({
    modules: createRegistry(), routes: createRegistry(), publicPages: createRegistry(), projectResources: createRegistry(), backups: createRegistry(), portableAssets: createRegistry(),
    duplicates: createRegistry(), migrations: createRegistry(), shares: createRegistry(),
    validators: createRegistry(), documentText: createRegistry(),
  }), (c, owner) => ({
    services,
    documentText: { add: value => c.documentText.add(owner, value) },
    modules: { add: value => c.modules.add(owner, value) },
    projectResources: { add: value => c.projectResources.add(owner, value) },
    publicPages: { add: value => c.publicPages.add(owner, value) },
    routes: { add: value => c.routes.add(owner, value) },
    portableAssets: { add: value => c.portableAssets.add(owner, value) },
    backups: { add: value => c.backups.add(owner, value) },
    duplicates: { add: value => c.duplicates.add(owner, value) },
    migrations: { add: value => c.migrations.add(owner, value) },
    shares: { add: value => c.shares.add(owner, value) },
    validators: { add: value => c.validators.add(owner, value) },
  }), c => Object.values(c).forEach(registry => registry.seal()));
}
