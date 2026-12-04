import type { Contribution, ModuleDefinition } from './contracts.js';
export interface Registry<T extends Contribution> {
  add(owner: string, value: T): void;
  get(id: string): T | undefined;
  list(): readonly T[];
  seal(): void;
}
const valid = (id: string) => /^[a-z][a-z0-9_.:-]*$/.test(id);
export function createRegistry<T extends Contribution>(): Registry<T> {
  const values = new Map<string, { owner: string; value: T }>();
  let sealed = false;
  return {
    add(owner, value) {
      if (sealed) throw new Error(`${owner}/${value.id}: registry is sealed`);
      if (!valid(owner) || !valid(value.id) || !(value.id === owner || value.id.startsWith(`${owner}.`) || value.id.startsWith(`${owner}:`)))
        throw new Error(`${owner}/${value.id}: invalid ownership`);
      if (value.order !== undefined && !Number.isFinite(value.order)) throw new Error(`${owner}/${value.id}: invalid order`);
      const previous = values.get(value.id);
      if (previous) throw new Error(`${owner}/${value.id}: duplicate contribution owned by ${previous.owner}`);
      values.set(value.id, { owner, value: Object.freeze({ ...value }) as T });
    },
    get(id) { return values.get(id)?.value; },
    list() { return Object.freeze([...values.values()].map(v => v.value).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))); },
    seal() { sealed = true; },
  };
}
/** Aliases and canonical names share one namespace, including legacy names. */
export function createAliases<T extends Contribution>(canonical: Registry<T>) {
  const aliases = new Map<string, { owner: string; target: string }>();
  let sealed = false;
  return {
    add(owner: string, id: string, target: string) {
      if (sealed) throw new Error(`${owner}/${id}: aliases are sealed`);
      if (!valid(owner) || !valid(id) || !canonical.get(target) || !(target === owner || target.startsWith(`${owner}.`) || target.startsWith(`${owner}:`))) throw new Error(`${owner}/${id}: invalid alias ownership or target`);
      if (canonical.get(id) || aliases.has(id)) throw new Error(`${owner}/${id}: alias collision`);
      aliases.set(id, { owner, target });
    },
    get(id: string): T | undefined { return canonical.get(aliases.get(id)?.target ?? id); },
    seal() {
      for (const [id, alias] of aliases) if (canonical.get(id)) throw new Error(`${alias.owner}/${id}: alias collision`);
      sealed = true;
    },
  };
}
export function orderModules<A>(modules: readonly ModuleDefinition<A>[]): readonly ModuleDefinition<A>[] {
  const byId = new Map<string, ModuleDefinition<A>>();
  for (const entry of modules) {
    if (!valid(entry.id) || byId.has(entry.id)) throw new Error(`${entry.id}: invalid or duplicate module`);
    byId.set(entry.id, entry);
  }
  const done = new Set<string>(), visiting = new Set<string>(), ordered: ModuleDefinition<A>[] = [];
  function visit(id: string, owner: string) {
    const entry = byId.get(id);
    if (!entry) throw new Error(`${owner}: missing dependency ${id}`);
    if (visiting.has(id)) throw new Error(`${owner}: dependency cycle at ${id}`);
    if (done.has(id)) return;
    visiting.add(id);
    for (const dependency of [...(entry.requires ?? [])].sort()) visit(dependency, id);
    visiting.delete(id); done.add(id); ordered.push(entry);
  }
  for (const id of [...byId.keys()].sort()) visit(id, id);
  return ordered;
}
/** Build privately and publish only after every registration and seal succeeds. */
export function bootModules<A, C>(modules: readonly ModuleDefinition<A>[], create: () => C, api: (container: C, owner: string) => A, seal: (container: C) => void): C {
  const ordered = orderModules(modules);
  const container = create();
  for (const entry of ordered) {
    try { entry.register(api(container, entry.id)); }
    catch (error) { throw new Error(`${entry.id}: registration failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  }
  seal(container);
  return container;
}
