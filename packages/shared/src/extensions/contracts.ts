export interface Contribution { id: string; order?: number }
export interface ModuleDefinition<A> {
  id: string;
  requires?: readonly string[];
  register(api: A): void;
}
export interface ModuleDescriptor extends Contribution { label: string }
export interface Alias extends Contribution { target: string }
