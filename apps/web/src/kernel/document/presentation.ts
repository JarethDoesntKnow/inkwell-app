import type { ScriptMeta, ScriptDoc } from '@inkwell/shared/kernel';

interface DocumentPresentation {
  lineTypes(meta: ScriptMeta): [string, string][];
  revisionLayout(script: ScriptDoc): { pages: readonly { label: string; revisions: readonly string[] }[]; sceneNumbers: ReadonlyMap<string, string> };
}

let installed: DocumentPresentation;
export function installDocumentPresentation(presentation: DocumentPresentation) { installed = presentation; }
export function documentPresentation() { return installed; }
