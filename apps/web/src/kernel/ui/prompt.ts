import { useStore } from '../../lib/store.js';

export function prompt(title: string, label: string, value: string, onSubmit: (v: string) => void, okLabel?: string) {
  useStore.getState().set({ modal: { kind: 'prompt', title, label, value, onSubmit, okLabel } });
}
