import type { OpenView, OpenModal } from './api.js';
import { webModules } from './current.js';
import { allLeaves, saveLayout, useStore } from '../../lib/store.js';
export function openView(value: OpenView, split?: 'row' | 'col') {
 const spec = webModules().views.get(value.kind) || webModules().views.list().find(s => s.aliases?.includes(value.kind));
 if (!spec) throw new Error(`Unknown view ${value.kind}`);
 const payload = spec.parse(value.payload, spec.version);
 const legacy = spec.aliases?.[0] || spec.id;
 useStore.getState().openTab({ kind: legacy as OpenView['kind'], version: spec.version, payload, ...payload }, { split });
}
export function updateViewPayload(tabId: string, value: OpenView) {
 const spec = webModules().views.get(value.kind);
 if (!spec) return;
 const state = useStore.getState();
 const layout = structuredClone(state.layout);
 const tab = allLeaves(layout).flatMap(leaf => leaf.tabs).find(item => item.id === tabId);
 if (!tab || tab.kind !== value.kind) return;
 const payload = spec.parse(value.payload, spec.version);
 Object.assign(tab, payload, { payload, version: spec.version });
 useStore.setState({ layout });
 saveLayout(state.projectId, layout);
}
export function openModal(value: OpenModal) {
 const spec = webModules().modals.get(value.kind);
 if (!spec) throw new Error(`Unknown modal ${value.kind}`);
 const payload = spec.parse(value.payload, spec.version);
 useStore.setState({ modal: { kind: 'extension', modalKind: spec.id, version: spec.version, payload } });
}

export function openPanel<K extends keyof import('./api.js').PanelPayloads>(id: K, value: import('./api.js').PanelPayloads[K]) {
 const spec = webModules().panels.list().find(s => s.id === id || s.alias === id);
 if (!spec) throw new Error(`Unknown panel ${id}`);
 const payload = spec.parse(value, spec.version);
 useStore.setState({ rightOpen: true, rightTab: id, rightPayload: { version: spec.version, payload } });
}
