import { createContext, type ComponentType } from 'react';

export const ScriptEditorContext = createContext<ComponentType<{ docId: string; tabId: string }> | null>(null);
