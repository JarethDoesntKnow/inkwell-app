import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { ModalFocusScope } from '../../kernel/ui/ModalFrame.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { LazyBoundary } from '../../core/modules/hosts.js';

const filterModalSpec = {
  load: chunkLoader(() => import('./FilterModal.js'), m => ({ default: m.FilterModal })),
};

export default function FilterDialog() {
  const [filter, setFilter] = useState<null | 'dialogue' | 'scenes' | 'types'>(null);
  useEffect(() => {
    const on = (e: Event) => flushSync(() => setFilter((e as CustomEvent).detail));
    window.addEventListener('inkwell:filter', on);
    return () => window.removeEventListener('inkwell:filter', on);
  }, []);
  if (!filter) return null;
  const close = () => setFilter(null);
  return (
    <ModalFocusScope key={filter}>
      <LazyBoundary spec={filterModalSpec} kind="modal" mode={filter} onClose={close} />
    </ModalFocusScope>
  );
}
