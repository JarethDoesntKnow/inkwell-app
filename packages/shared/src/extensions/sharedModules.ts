import { createRegistry, type Registry } from './registry.js';
import type { ModuleDescriptor } from './contracts.js';
import type { MetadataPolicy, PortableCodec, PortableContext, TagResolver } from './portable.js';
import { portableAssets, remapPortableAssets, collectPortable, extractPortable, restorePortable } from './portable.js';
import type { PortableValues } from '../kernel/document/carried.js';

export interface ProjectScopeContributor {
  id: string;
  scopes(project: import('yjs').Doc): (root: string, key: string | null) => string | null;
}

export interface SharedModules extends Registry<ModuleDescriptor> {
  portable: Registry<PortableCodec>;
  tagResolvers: Registry<TagResolver>;
  metadata: Registry<MetadataPolicy>;
  projectScopes: Registry<ProjectScopeContributor>;
}

export function createSharedRegistries(): SharedModules {
  return Object.assign(createRegistry<ModuleDescriptor>(), {
    portable: createRegistry<PortableCodec>(),
    tagResolvers: createRegistry<TagResolver>(),
    metadata: createRegistry<MetadataPolicy>(),
    projectScopes: createRegistry<ProjectScopeContributor>(),
  });
}

let registries = createSharedRegistries();
export function installSharedRegistries(value: SharedModules) { registries = value; }
export function portableCodecs() { return registries.portable.list(); }
export function metadataPolicies() { return registries.metadata.list(); }
export function tagResolvers() { return registries.tagResolvers.list(); }
export function collectCarried(ctx: PortableContext, replace = false, onError?: (codec: PortableCodec, error: unknown) => void) {
  return collectPortable(registries.portable, ctx, replace, onError);
}
export function extractCarried(script: PortableContext['script']) { return extractPortable(registries.portable, script); }
export function restoreCarried(ctx: PortableContext, values: PortableValues, mode: 'merge' | 'replace' = 'merge') { restorePortable(registries.portable, ctx, values, mode); }
export function prepareScript(ctx: PortableContext) { return portableCodecs().reduce((script, codec) => codec.prepare?.({ ...ctx, script }) ?? script, ctx.script); }
export function needsCarriedRestore(script: PortableContext['script'], values: PortableValues) { return Object.keys(values).length > 0 || portableCodecs().some(codec => codec.applies?.(script)); }

export function carriedAssets(values: import('../kernel/document/carried.js').PortableValues) {
  return portableAssets(registries.portable, values);
}
export function mapCarriedAssets(values: Parameters<typeof remapPortableAssets>[1], stores: Parameters<typeof remapPortableAssets>[2]) {
  return remapPortableAssets(registries.portable, values, stores);
}

export function projectScopeResolvers(project: import('yjs').Doc) {
  return registries.projectScopes.list().map(entry => entry.scopes(project));
}
