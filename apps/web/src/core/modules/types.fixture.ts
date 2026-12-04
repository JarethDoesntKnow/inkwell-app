import type { OpenView, ModalPayloads, PreferenceValues } from './api.js';
const view: OpenView = { kind: 'breakdown.sheet', payload: { docId: 'd' } };
// @ts-expect-error document identifiers must be strings
const invalidView: OpenView = { kind: 'breakdown.sheet', payload: { docId: 1 } };
// @ts-expect-error share modals require a resource
const invalidModal: ModalPayloads['share.links'] = {};
// @ts-expect-error undeclared preference keys are rejected
const invalidPreference: keyof PreferenceValues = 'missing.mode';
void [view, invalidView, invalidModal, invalidPreference];
