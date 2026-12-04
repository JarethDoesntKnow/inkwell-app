export interface PortableEntry { version: number; value: unknown }
export type PortableValues = Record<string, PortableEntry>;
export interface CarriedData { version: number; modules: PortableValues }

export interface CarriedAlias { metaKey: string; xmlKey: string }
export const CARRIED_ENVELOPE_ALIAS: CarriedAlias = { metaKey: 'extensions', xmlKey: 'InkwellExtensions' };

export const CARRIED_ASSETS_ALIAS: CarriedAlias = { metaKey: 'inkwellAssets', xmlKey: 'InkwellAssets' };
