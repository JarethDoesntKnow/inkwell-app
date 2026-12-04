import type {} from '../../core/modules/api.js';
type Resource = { kind: string; docId?: string; resourceId?: string; title: string; disclosure?: string };
declare module '../../core/modules/api.js' { interface ModalPayloads { 'share.links': { resource: Resource } } interface LegacyModals { sharelinks: { kind: 'sharelinks'; resource: Resource } } }
