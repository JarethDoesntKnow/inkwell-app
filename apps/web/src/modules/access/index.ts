import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

export const module: WebModule = {
  id: 'access',
  register(api) {
    registerCommandGroup(api, [
      { id: 'access.file-share', opensModal: true, alias: 'file:share', name: 'Share project / invite collaborators', category: 'File', legacyOrder: 25 },
    ], () => import('./commandActions.js'));
    api.appPages.add({
      id: 'access.invite', allowGuest: true,
      match: path => path.match(/^\/invite\/([\w-]+)/)?.[1] ?? null,
      load: chunkLoader(
        () => import('./InviteScreen.js'),
        ({ InviteScreen }) => ({ default: ({ payload, loggedIn }: { payload: string; loggedIn: boolean }) => createElement(InviteScreen, { token: payload, loggedIn }) }),
      ),
    });
    api.modals.add({
      id: 'access.unlock', alias: 'unlock', version: 1, useShellBoundary: true,
      parse(raw: unknown) {
        const value = raw as { projectId?: unknown } | null;
        if (typeof value?.projectId !== 'string') throw new Error('Invalid unlock payload');
        return { projectId: value.projectId };
      },
      load: chunkLoader(
        () => import('./UnlockModal.js'),
        ({ UnlockModal }) => ({ default: ({ value, onClose }: { value: { projectId: string }; onClose: () => void }) => createElement(UnlockModal, { ...value, onClose }) }),
      ),
    });
    api.modals.add({
      id: 'access.share', alias: 'share', version: 1, useShellBoundary: true,
      parse() {},
      load: chunkLoader(
        () => import('./Share.js'),
        ({ ShareModal }) => ({ default: ShareModal }),
      ),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyModals { share: { kind: 'share' }; unlock: { kind: 'unlock'; projectId: string } }
}
