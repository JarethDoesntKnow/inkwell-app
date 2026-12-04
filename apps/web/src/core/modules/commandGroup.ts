import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { Command, CommandSpec, WebModuleAPI } from './api.js';

export function registerCommandGroup(
  api: WebModuleAPI,
  specs: readonly (Omit<CommandSpec, 'load'> & { alias: string })[],
  load: () => Promise<{ commands: readonly Command[] }>,
) {
  for (const spec of specs) {
    api.commands.add({
      ...spec,
      load: chunkLoader(load, mod => {
        const command = mod.commands.find(command => command.id === spec.alias);
        if (!command) throw new Error(`Command unavailable: ${spec.alias}`);
        return command;
      }),
    });
  }
}
