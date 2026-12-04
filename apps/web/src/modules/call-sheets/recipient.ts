import type { CallSheet } from '@inkwell/shared/modules/call-sheets';

export type RecipientActionContext = {
  kind: 'recipient' | 'public-contact';
  row: CallSheet['recipients'][number] | CallSheet['publicContacts'][number];
  editable: boolean;
  version(field: string): readonly string[];
  label(name: string): string;
  accept(values: Record<string, unknown>): void;
};
