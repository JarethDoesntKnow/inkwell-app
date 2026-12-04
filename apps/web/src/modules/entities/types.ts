import type {} from '../../core/modules/api.js';
declare module '../../core/modules/api.js' { interface PanelPayloads { links: Record<string, never> } interface ViewPayloads { entity: { ref: string }; 'entities.page': { ref: string } } }
