export interface StoredTab { id: string; kind: string; version: number; payload: unknown }
export interface UIContext { projectId: string | null; docId: string | null; activeTab: StoredTab | null; canEdit: boolean; isAdmin?: boolean; projectRole?: string | null }
export interface ViewContext<P> extends UIContext { payload: P; projectDoc?: import('yjs').Doc }
export interface HistoryTarget { canUndo(): boolean; canRedo(): boolean; undo(): void; redo(): void }
