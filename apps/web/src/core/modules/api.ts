import type { UIContext, ViewContext, HistoryTarget } from './viewContext.js';
export type { UIContext, ViewContext, HistoryTarget, StoredTab } from './viewContext.js';
import type { EditorView } from 'prosemirror-view';
import type { DocConnection } from '../../kernel/sync/connections.js';
import type { GraphKindSpec, EdgeKindSpec, GraphContributor, EntitySpec } from '../graph/contracts.js';
import type { ComponentType, ReactNode } from 'react';
import type { Contribution, ModuleDefinition, ModuleDescriptor, Registry } from '@inkwell/shared/extensions';
export interface ViewPayloads {}
export interface LegacyTabKinds {}
export interface LeftPanelKinds {}
export interface LegacyRightPanelKinds {}
export interface ModalPayloads {}
export interface PanelPayloads {}
export interface LegacyModals {}
export interface PreferenceValues {}
export interface FlatPreferences {}
export type ViewKind = Extract<keyof ViewPayloads, string>;
export type OpenView = { [K in ViewKind]: { kind: K; payload: ViewPayloads[K] } }[ViewKind];
export interface ViewSpec<P> extends Contribution {
  version: number;
  parse(raw: unknown, version: number): P;
  defaultPayload(tab: { docId?: string; ref?: string }): P;
  label: string;
  icon: string;
  scope: 'application' | 'project' | 'document';
  title(ctx: ViewContext<P>): string;
  load(): Promise<{ default: ComponentType<ViewContext<P>> }>;
  aliases?: string[];
  useWorkspaceBoundary?: boolean;
  canSplit?: boolean;
  history?: (ctx: ViewContext<P>) => HistoryTarget | null | Promise<HistoryTarget | null>;
  loadHistory?: () => Promise<{ target(ctx: ViewContext<P>): HistoryTarget | null | Promise<HistoryTarget | null> }>;
}
export type ModalKind = Extract<keyof ModalPayloads, string>;
export type OpenModal = { [K in ModalKind]: { kind: K; payload: ModalPayloads[K] } }[ModalKind];
export interface PreferenceSpec<T> extends Contribution {
 scope?: 'device';
 flatKey?: keyof FlatPreferences;
 version: number; defaultValue: T; legacyKey?: string; parse(raw: unknown): T;
}
export interface Command {
  id: string;
  name: string;
  category: string;
  hotkey?: string;
  legacyOrder?: number;
  /** Fixed key shown in the shortcuts panel but handled by the editor itself. */
  editorKey?: string;
  /** Allowed while typing in inputs. */
  global?: boolean;
  when?: () => boolean;
  run: () => unknown;
}

export interface CommandSpec extends Contribution {
  alias?: string;
  legacyOrder?: number;
  editorKey?: string;
  name: string; category: string; hotkey?: string; global?: boolean; opensModal?: boolean;
  when?: (ctx: UIContext) => boolean;
  load(): Promise<{ run(): unknown }>;
}
export interface CommandProvider extends Contribution {
  commands(meta: StatusContext['meta']): readonly CommandSpec[];
}
export interface ActionSpec extends Contribution {
 slot: string; load(): Promise<{ default: ComponentType<{ docId: string; context?: unknown }> }>;
}
export interface SlotSpec extends Contribution {
  label: string; icon?: ReactNode; scope: 'application' | 'project' | 'document';
  load(): Promise<{ default: ComponentType }>;
}
export interface StatusContext {
  docId: string | null;
  meta: import('@inkwell/shared/kernel').ScriptMeta | null;
}
export interface StatusSpec extends Omit<SlotSpec, 'load'> {
  placement?: 'left' | 'main';
  quiet?: boolean;
  load(): Promise<{ default: ComponentType<StatusContext> }>;
}
export interface PanelSpec<P> extends Contribution {
 side?: 'left';
 alias: string; label: string; icon?: ReactNode; scope: 'application' | 'project' | 'document';
 version: number; parse(raw: unknown, version: number): P;
 useSidebarBoundary?: boolean;
 load(): Promise<{ default: ComponentType<{ payload: P; docId?: string; projectId?: string }> }>;
}
export interface ModalSpec<P> extends Contribution {
  alias: string; version: number; parse(raw: unknown, version: number): P;
  useShellBoundary?: boolean;
  load(): Promise<{ default: ComponentType<{ value: P; onClose(): void }> }>;
}
export interface EditorOverlayContext {
  docId: string;
  view: EditorView;
  conn: DocConnection;
  version: number;
  canEdit: boolean;
}
export interface EditorOverlaySpec extends Contribution {
  visible?(ctx: EditorOverlayContext, preference: <K extends keyof PreferenceValues>(id: K) => PreferenceValues[K]): boolean;
  focusLoading?: boolean | {
    subscribe(listener: () => void): () => void;
    requested(ctx: EditorOverlayContext): boolean;
  };
  load(): Promise<{ default: ComponentType<EditorOverlayContext> }>;
}
export interface ProjectEffectContext {
  projectId: string;
  conn: DocConnection;
  canEdit: boolean;
}
export interface ProjectEffectSpec extends Contribution {
  load(): Promise<{ default: ComponentType<ProjectEffectContext> }>;
}
export interface DatabaseSectionContext {
  conn: DocConnection;
  canEdit: boolean;
  active: boolean;
  query: string;
}
export interface DatabaseTabSpec extends Contribution {
  label: string;
  icon?: ReactNode;
  recordKind?: 'character' | 'location';
  search?: boolean;
  keepMounted?: boolean;
  load(): Promise<{ default: ComponentType<DatabaseSectionContext> }>;
}

export interface AppPageSpec<P> extends Contribution {
  allowGuest?: boolean;
  match(path: string): P | null;
  load(): Promise<{ default: ComponentType<{ payload: P; loggedIn: boolean }> }>;
}

export interface PublicPageSpec<P> extends Contribution {
  path: string;
  parseParams(params: Readonly<Record<string, string>>): P;
  load(): Promise<{ default: ComponentType<P> }>;
}
export interface ShareRendererSpec<P> extends Contribution {
  parseData(raw: unknown): P;
  load(): Promise<{ default: ComponentType<{ data: P }> }>;
}

export interface ShellSlotSpec extends Contribution {
  slot: 'modal' | 'ribbon' | 'effects' | 'reports.sessionWords';
  load(): Promise<{ default: ComponentType }>;
}
export interface AppEffectContext {
  getState(): { projectId: string | null; projects: readonly { id: string; name: string; documents: readonly { id: string; name: string; kind: string }[] }[]; prefs: { localBackupMinutes: number } };
  allConnections(): DocConnection[];
}
export interface AppEffectSpec extends Contribution {
  start(context: AppEffectContext): { beforeUnload?(): void; dispose(): void };
}

export interface DocumentExportSpec extends Contribution {
  kind: string;
  title: string;
  fallbackName: string;
  formats: readonly { id: string; label: string; ext: string; mime: string }[];
  serialize(doc: import('yjs').Doc, format: string, name: string): string | Promise<string>;
}

interface ProjectContributions {
  appEffects: AppEffectSpec;
  documentExports: DocumentExportSpec;
  commandProviders: CommandProvider;
  shellSlots: ShellSlotSpec;
  editorOverlays: EditorOverlaySpec;
  projectEffects: ProjectEffectSpec;
  databaseTabs: DatabaseTabSpec;
  taggerSections: SlotSpec;
  graphKinds: GraphKindSpec;
  edgeKinds: EdgeKindSpec;
  graphContributors: GraphContributor;
  entities: EntitySpec;
}
type ModuleAdditions = { [K in keyof ProjectContributions]: { add(value: ProjectContributions[K]): void } };
type ModuleRegistries = { [K in keyof ProjectContributions]: Registry<ProjectContributions[K]> };
export interface WebModuleAPI extends ModuleAdditions {
  appPages: { add<P>(value: AppPageSpec<P>): void };
  publicPages: { add<P>(value: PublicPageSpec<P>): void };
  shareRenderers: { add<P>(value: ShareRendererSpec<P>): void };
  resolveEntity(ref: string): EntitySpec | undefined;
  actions: { add(value: ActionSpec): void };
  prefs: { add<T>(value: PreferenceSpec<T>): void };
  modules: { add(value: ModuleDescriptor): void };
  views: { add<P>(value: ViewSpec<P>): void };
  commands: { add(value: CommandSpec): void };
  panels: { add<P>(value: PanelSpec<P>): void };
  status: { add(value: StatusSpec): void };
  modals: { add<P>(value: ModalSpec<P>): void };
}
export interface WebRegistries extends ModuleRegistries {
  appPages: Registry<AppPageSpec<any>>;
  publicPages: Registry<PublicPageSpec<any>>;
  shareRenderers: Registry<ShareRendererSpec<any>>;
  actions: Registry<ActionSpec>;
  prefs: Registry<PreferenceSpec<any>>;
  modules: Registry<ModuleDescriptor>;
  views: Registry<ViewSpec<any>>;
  commands: Registry<CommandSpec>;
  panels: Registry<PanelSpec<any>>;
  status: Registry<StatusSpec>;
  modals: Registry<ModalSpec<any>>;
}
export type WebModule = ModuleDefinition<WebModuleAPI>;

export type { EdgeKindSpec, EntityContext, EntitySpec, GraphBuildSnapshot, GraphContributor, GraphKindSpec, ProjectReadSnapshot } from '../graph/contracts.js';
