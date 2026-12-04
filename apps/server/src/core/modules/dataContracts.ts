import type * as Y from 'yjs';
import type { ScriptDoc } from '@inkwell/shared/kernel';
import type { Contribution } from '@inkwell/shared/extensions';

export interface BackupReadContext { project: Y.Doc; projectId?: string; docId?: string; script?: ScriptDoc }
export interface BackupContribution extends Contribution {
  version?: number;
  fields(ctx: BackupReadContext): Record<string, unknown>;
  collect(ctx: BackupReadContext): Iterable<{ path: string; data: Uint8Array }>;
}
export interface IdRemapper { allocate(namespace: string, oldId: string, replacement?: string): string; require(namespace: string, oldId: string): string }
export interface DuplicateContext {
  source: Y.Doc; target: Y.Doc; docIds: ReadonlyMap<string, string>; ids: IdRemapper;
  remapOrphanDocument(id: string): string;
  scripts?: ReadonlyMap<string, ScriptDoc>;
  projects?: { source: string; target: string };
  rollback?(cleanup: () => void): void;
}
export interface DuplicateContribution extends Contribution {
  allocate(ctx: DuplicateContext): void;
  copy(ctx: DuplicateContext): void;
}

export interface PreparedAssets {
  ids: ReadonlyMap<string, string>;
  store(): void;
  cleanup(): void;
}
export interface PortableAssetStore extends Contribution {
  collect(projectId: string, ids: ReadonlySet<string>): unknown;
  prepare(projectId: string, ids: ReadonlySet<string>, raw: unknown): Promise<PreparedAssets>;
}
