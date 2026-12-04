import type { WebRegistries } from '../modules/api.js';

export const graphKindId = (spec: { id: string; alias?: string }) => spec.alias ?? spec.id;

export function graphKinds({ graphKinds, edgeKinds }: WebRegistries) {
  const nodes = new Map(graphKinds.list().flatMap(spec => spec.alias ? [[spec.id, spec], [spec.alias, spec]] : [[spec.id, spec]]));
  const edges = new Map(edgeKinds.list().flatMap(spec => spec.alias ? [[spec.id, spec], [spec.alias, spec]] : [[spec.id, spec]]));
  return { node: (id: string) => nodes.get(id), edge: (id: string) => edges.get(id) };
}

export function entityFor(registries: WebRegistries, nodeKind: string) {
  const kind = registries.graphKinds.list().find(spec => spec.id === nodeKind || spec.alias === nodeKind);
  return kind && registries.entities.list().find(spec => spec.nodeKind === kind.id || spec.nodeKind === kind.alias);
}

export function entityForRef(registries: WebRegistries, ref: string) {
  const separator = ref.indexOf(':');
  return entityFor(registries, separator < 0 ? ref : ref.slice(0, separator));
}
