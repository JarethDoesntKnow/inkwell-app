import type {} from '../../core/modules/api.js';
declare module '../../core/modules/api.js' { interface ViewPayloads { breakdown: { docId: string }; 'breakdown.sheet': { docId: string } } interface PreferenceValues { 'breakdown.mode': boolean } }
