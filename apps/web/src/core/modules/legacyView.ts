import type { ViewSpec } from './api.js';

export function legacyView(
  id: string, alias: string, label: string, icon: string,
  scope: ViewSpec<void>['scope'], load: ViewSpec<void>['load'],
): ViewSpec<void> {
  return {
    id, aliases: [alias], label, icon, scope, load,
    version: 1, title: () => label, parse() {}, defaultPayload() {},
    useWorkspaceBoundary: true,
  };
}
