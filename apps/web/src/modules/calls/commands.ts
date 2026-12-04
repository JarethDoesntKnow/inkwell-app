import { openPanel } from '../../core/modules/navigation.js';

export function openCall() {
  openPanel('video', {});
}

export const commands = [{ id: 'view:video', run: openCall }];
