import type { Transaction } from 'prosemirror-state';
import { ySyncPluginKey } from 'y-prosemirror';

export const isRemote = (tr: Transaction) => !!tr.getMeta(ySyncPluginKey)?.isChangeOrigin || !!tr.getMeta('remote');
