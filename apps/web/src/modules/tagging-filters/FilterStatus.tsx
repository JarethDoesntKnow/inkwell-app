import { Filter } from 'lucide-react';
import type { StatusContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { setFilter } from './public.js';

export default function FilterStatus({ docId }: StatusContext) {
  const filter = useStore(s => docId ? s.filters[docId] : null);
  return <>
      {filter && (
        <button className="item" onClick={() => setFilter(null)} data-tooltip="Clear filter">
          <Filter size={12} /> Filtered · clear
        </button>
      )}
  </>;
}
