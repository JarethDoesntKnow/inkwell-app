import { installProjectResources } from '../kernel/sync/projectResources.js';
import { installDocumentValidators } from '../kernel/sync/validation.js';
import { installServerModules } from '../core/modules/current.js';
import { installSharedModules } from '@inkwell/shared/modules';
import { services } from '../core/modules/services.js';
import { createServerModules } from '../core/modules/registry.js';
import { mountModules } from '../core/modules/lifecycle.js';
import { migrateModules } from '../core/modules/migrations.js';
import { serverModules } from './modules.generated.js';
import type { ServerRegistries } from '../core/modules/api.js';
import type { Hono } from 'hono';
import type { Env } from '../auth.js';

export function bootServerModules() {
  installSharedModules();
  return createServerModules(serverModules, services);
}

let defaults: ServerRegistries | undefined;
export function defaultServerModules() {
  return defaults ??= bootServerModules();
}

export function registerModules(app: Hono<Env>, reserved?: Hono<Env>) {
  const registries = defaultServerModules();
  migrateModules(services.db, registries.migrations);
  installProjectResources(services, registries.projectResources.list());
  mountModules(app, registries, services, reserved);
}

installServerModules(defaultServerModules);
installDocumentValidators(() => defaultServerModules().validators);
