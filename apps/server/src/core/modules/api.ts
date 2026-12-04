import type { DocumentValidator } from '../../kernel/sync/validation.js';
export type { DocumentValidator } from '../../kernel/sync/validation.js';
import type { BackupContribution, DuplicateContribution, PortableAssetStore } from './dataContracts.js';
import type { ServerServices } from './services.js';
import type { ShareKind, ShareService } from './shares.js';
import type { Hono } from 'hono';
import type { Env } from '../../auth.js';
import type { Contribution, ModuleDefinition, ModuleDescriptor, Registry } from '@inkwell/shared/extensions';
import type { ProjectResources } from '../../kernel/sync/projectResources.js';
import type { Doc } from 'yjs';
import type { PublicPageContribution } from './publicPages.js';

export type { BackupContribution, DuplicateContribution, PortableAssetStore } from './dataContracts.js';
export type { ServerServices } from './services.js';
export type { ShareKind, ShareService } from './shares.js';
export type { Env } from '../../auth.js';
export type { DocumentRow } from '../../db.js';

export type RouteGroup =
  | { base: '/api'; access: 'authenticated'; routes(shares: ShareService): Hono<Env> }
  | { base: '/api/public'; access: 'public'; routes(shares: Pick<ShareService, 'resolve' | 'mediaProject'>): Hono };
export interface RouteContribution extends Contribution {
  groups: readonly RouteGroup[];
}
export { privateShareHeaders } from './publicPages.js';

export interface Migration extends Contribution {
  version: number;
  up(db: ServerServices['db']): void;
}
export interface DocumentTextLine {
  text: string;
  index: number;
  lineId?: string;
  type?: string;
}
export interface DocumentTextAdapter extends Contribution {
  kind: Exclude<import('../../db.js').DocumentRow['kind'], 'folder'>;
  lines(doc: Doc): Iterable<DocumentTextLine>;
}
export interface ServerRegistries {
  documentText: Registry<DocumentTextAdapter>;
  modules: Registry<ModuleDescriptor>;
  routes: Registry<RouteContribution>;
  publicPages: Registry<PublicPageContribution>;
  projectResources: Registry<ProjectResources>;
  backups: Registry<BackupContribution>;
  portableAssets: Registry<PortableAssetStore>;
  duplicates: Registry<DuplicateContribution>;
  migrations: Registry<Migration>;
  shares: Registry<ShareKind>;
  validators: Registry<DocumentValidator>;
}
type Additions = { [K in keyof ServerRegistries]: { add(value: ReturnType<ServerRegistries[K]['list']>[number]): void } };
export interface ServerModuleAPI extends Additions {
  readonly services: ServerServices;
}
export type ServerModule = ModuleDefinition<ServerModuleAPI>;
