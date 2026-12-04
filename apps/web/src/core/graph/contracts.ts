import type { ComponentType, ReactNode } from 'react';
import type { Doc } from 'yjs';
import type { ScriptDoc } from '@inkwell/shared/kernel';
import type { composeGraph, Contribution, GraphFragment, GraphNode, ProjectGraph } from '@inkwell/shared/extensions';
import type { CharacterEntry, LocationEntry } from '@inkwell/shared/kernel/document/namedRecords';
import type { HistoryTarget, ViewContext } from '../modules/viewContext.js';

export interface GraphDocument {
  id: string;
  name: string;
  kind: string;
  script?: ScriptDoc | null;
  markdown?: string;
}

export interface ProjectReadSnapshot {
  project: Doc;
  documents: readonly GraphDocument[];
  characters: CharacterEntry[];
  locations: LocationEntry[];
}
export interface GraphBuildSnapshot extends ProjectReadSnapshot {
  base: ProjectGraph;
}

export interface GraphKindSpec extends Contribution {
  alias?: string;
  label: string;
  singular: string;
  color: string;
  show: boolean;
  linkOrder: number;
  linkColor?: (node: GraphNode) => string | undefined;
  categoryLabel?: (category: string) => string;
}
export interface EdgeKindSpec extends Contribution {
  alias?: string;
}
export interface GraphContributor extends Contribution {
  load(): Promise<{
    subscribe?(project: Doc, invalidate: () => void): () => void;
    projectDocuments?(snapshot: ProjectReadSnapshot): readonly GraphDocument[];
    projectRecords?(project: Doc): Pick<ProjectReadSnapshot, 'characters' | 'locations'>;
    build?(snapshot: GraphBuildSnapshot): GraphFragment;
    finalize?(snapshot: GraphBuildSnapshot, kinds: Parameters<typeof composeGraph>[1]): ProjectGraph;
  }>;
}
export interface EntityContext {
  node: GraphNode;
  links: ReactNode;
  showGraph: ReactNode;
}
export interface EntityNavigation {
  openPage(ref: string): void;
  openDocument(kind: 'notes' | 'script', docId: string): void;
  openRecord(kind: 'character' | 'location', name: string): void;
  revealScene(docId: string, lineId: string): void;
}
export interface EntitySpec extends Contribution {
  nodeKind: string;
  title?(ref: string, project?: Doc): string;
  open?(node: GraphNode, from: 'graph' | 'links', navigation: EntityNavigation): boolean;
  load?(): Promise<{ default: ComponentType<EntityContext> }>;
  loadHistory?: () => Promise<{ target(ctx: ViewContext<{ ref: string }>): HistoryTarget | null }>;
  history?: (ctx: ViewContext<{ ref: string }>) => HistoryTarget | null;
}
