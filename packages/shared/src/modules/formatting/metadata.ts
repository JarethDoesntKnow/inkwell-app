import type { MetadataFormatPolicy } from '../../kernel/document/cleanMeta.js';
import { resolveFormat, TEMPLATES } from './format.js';

export const metadataFormat: MetadataFormatPolicy = {
  hasTemplate: id => Object.hasOwn(TEMPLATES, id),
  elements: meta => resolveFormat(meta).elements,
};
