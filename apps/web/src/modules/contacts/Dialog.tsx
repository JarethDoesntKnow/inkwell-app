import type { ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';

export function ContactDialog({ children, ...props }: ComponentProps<typeof ModalFrame>) {
  return createPortal(<ModalFrame {...props} className={['contacts-dialog', props.className].filter(Boolean).join(' ')}><div className="modal-body">{children}</div></ModalFrame>, document.body);
}
