import { bootModules, createRegistry } from '@inkwell/shared/extensions';
import { checkPublicPaths } from './publicPaths.js';
import { builtIns } from './builtIns.js';
import { entityForRef, graphKinds } from '../graph/registry.js';
import type { WebModule, WebRegistries } from './api.js';
export function createWebModules(entries: readonly WebModule[]): WebRegistries {
  return bootModules([builtIns, ...entries], () => ({ documentExports: createRegistry(), appPages: createRegistry(), publicPages: createRegistry(), shareRenderers: createRegistry(), appEffects: createRegistry(), commandProviders: createRegistry(), shellSlots: createRegistry(), actions: createRegistry(), prefs: createRegistry(), modules: createRegistry(), views: createRegistry(), commands: createRegistry(), panels: createRegistry(), status: createRegistry(), modals: createRegistry(), editorOverlays: createRegistry(), projectEffects: createRegistry(), databaseTabs: createRegistry(), taggerSections: createRegistry(), graphKinds: createRegistry(), edgeKinds: createRegistry(), graphContributors: createRegistry(), entities: createRegistry() } as WebRegistries),
    (c, owner) => ({
      documentExports: { add: v => c.documentExports.add(owner, v) },
      appPages: { add: value => c.appPages.add(owner, value) },
      publicPages: { add: value => c.publicPages.add(owner, value) },
      shareRenderers: { add: value => c.shareRenderers.add(owner, value) },
      resolveEntity: ref => entityForRef(c, ref),
      editorOverlays: { add: value => c.editorOverlays.add(owner, value) },
      projectEffects: { add: value => c.projectEffects.add(owner, value) },
      databaseTabs: { add: value => c.databaseTabs.add(owner, value) },
      taggerSections: { add: value => c.taggerSections.add(owner, value) },
      graphKinds: { add: value => c.graphKinds.add(owner, value) },
      edgeKinds: { add: value => c.edgeKinds.add(owner, value) },
      graphContributors: { add: value => c.graphContributors.add(owner, value) },
      entities: { add: value => c.entities.add(owner, value) },
      commandProviders: { add: v => c.commandProviders.add(owner, v) },
      appEffects: { add: v => c.appEffects.add(owner, v) },
      shellSlots: { add: v => c.shellSlots.add(owner, v) },
      actions: { add: v => c.actions.add(owner, v) },
      prefs: { add: v => c.prefs.add(owner, v) },
      modules: { add: v => c.modules.add(owner, v) },
      views: { add: v => c.views.add(owner, v) },
      commands: { add: v => c.commands.add(owner, v) },
      panels: { add: v => c.panels.add(owner, v) },
      status: { add: v => c.status.add(owner, v) },
      modals: { add: v => c.modals.add(owner, v) },
    }), c => {
      checkPublicPaths(c.publicPages.list());
      for (const registry of [c.views, c.commands, c.modals, c.panels, c.graphKinds, c.edgeKinds]) {
        const names = new Set(registry.list().map(v => v.id));
        for (const value of registry.list()) {
          const aliases = 'aliases' in value ? value.aliases || [] : 'alias' in value && value.alias ? [value.alias] : [];
          for (const alias of aliases) { if (names.has(alias)) throw new Error(`${value.id}: alias collision ${alias}`); names.add(alias); }
        }
      }
      const kinds = graphKinds(c);
      const entities = new Set<string>();
      for (const entity of c.entities.list()) {
        const kind = kinds.node(entity.nodeKind);
        if (!kind) throw new Error(`${entity.id}: unknown node kind ${entity.nodeKind}`);
        if (entities.has(kind.id)) throw new Error(`${entity.id}: duplicate entity for ${kind.id}`);
        entities.add(kind.id);
      }
      Object.values(c).forEach(r => r.seal());
    });
}
