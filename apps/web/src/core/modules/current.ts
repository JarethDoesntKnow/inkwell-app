import type { WebRegistries } from './api.js';

let current: WebRegistries;
export function installWebModules(registries: WebRegistries) { current = registries; }
export function webModules() { return current; }
