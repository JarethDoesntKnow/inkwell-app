import type { ServerRegistries } from './api.js';

let current: (() => ServerRegistries) | undefined;
export function installServerModules(load: () => ServerRegistries) { current = load; }
export function serverModules() { return current?.(); }
