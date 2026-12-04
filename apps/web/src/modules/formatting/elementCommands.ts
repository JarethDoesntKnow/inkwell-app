import { resolveFormat } from '@inkwell/shared/modules/formatting';
import type { CommandProvider, CommandSpec } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

const ELEMENTS: [string, string, string][] = [
  ['scene', 'Scene Heading', '1'],
  ['action', 'Action', '2'],
  ['character', 'Character', '3'],
  ['parenthetical', 'Parenthetical', '4'],
  ['dialogue', 'Dialogue', '5'],
  ['transition', 'Transition', '6'],
  ['shot', 'Shot', '7'],
  ['note', 'Note', '8'],
  ['section', 'Act / Section', '9'],
  ['synopsis', 'Synopsis', '0'],
  ['centered', 'Centered', ''],
  ['lyrics', 'Lyrics', ''],
];

const startOrder = 106;
const loadChangeElementType = () => import('./changeElementType.js');

function elementCommand(type: string, label: string, legacyOrder: number, key?: string): CommandSpec {
  return {
    id: `formatting.element.${type}`, alias: `el:${type}`, name: `Element: ${label}`,
    category: 'Element', hotkey: key ? `Mod-Alt-${key}` : undefined, legacyOrder,
    load: chunkLoader(loadChangeElementType, ({ changeElementType }) => ({ run: () => changeElementType(type) })),
  };
}

const standard = ELEMENTS.map(([type, label, key], index) => elementCommand(type, label, startOrder + index, key));
const standardTypes = new Set(ELEMENTS.map(([type]) => type));

export const elementCommands: CommandProvider = {
  id: 'formatting.element-commands',
  commands(meta) {
    if (!meta) return standard;
    const format = resolveFormat(meta);
    return [...standard, ...format.order.filter(type => !standardTypes.has(type))
      .map((type, index) => elementCommand(type, format.elements[type]?.label || type, startOrder + standard.length + index))];
  },
};
