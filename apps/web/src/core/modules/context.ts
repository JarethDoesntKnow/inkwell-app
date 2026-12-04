import { createContext, useContext } from 'react';
import type { WebRegistries } from './api.js';
export const ModuleContext = createContext<WebRegistries | null>(null);
export function useModules(): WebRegistries {
  const value = useContext(ModuleContext);
  if (!value) throw new Error('ModuleContext is missing');
  return value;
}
