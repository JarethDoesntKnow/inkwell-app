import { sharedModules } from './modules.generated.js';
import { bootModules } from '../extensions/registry.js';
import { createSharedRegistries, installSharedRegistries, type SharedModules } from '../extensions/sharedModules.js';
import { installScriptCodec } from '../kernel/document/scriptCodec.js';
import { createYScriptCodec } from '../kernel/document/yScriptCodec.js';
import { metadataFormat } from '../modules/formatting/index.js';
import { createTagCodec } from '../modules/tagging-filters/index.js';

export function createSharedModules(): SharedModules {
  return bootModules(sharedModules, createSharedRegistries,
    registry => registry, registry => {
      registry.seal();
      registry.portable.seal();
      registry.tagResolvers.seal();
      registry.metadata.seal();
      registry.projectScopes.seal();
    });
}

export function installSharedModules() {
  installSharedRegistries(createSharedModules());
  installScriptCodec(metadataFormat, createTagCodec, createYScriptCodec);
}
