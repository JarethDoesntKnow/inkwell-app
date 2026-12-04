import { canonicalJson, draftPublicationBasis, type CallSheet } from '@inkwell/shared/modules/call-sheets';

export function publishDraftVersion(
  sheet: CallSheet,
  dayVersion: string | undefined,
  warnings: readonly string[],
) {
  return canonicalJson([dayVersion, warnings, draftPublicationBasis(sheet)]);
}
