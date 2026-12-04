import { BREAKDOWN_CATEGORIES, categoryOf, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { openView } from '../../core/modules/navigation.js';
import { TagsPane } from '#modules/tagging-filters';
import { useStore } from '../../lib/store.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useMeta } from '../../lib/hooks.js';
import { useElementIndex } from './data.js';

export default function TaggerSection() {
  const projectId = useStore(s => s.projectId);
  const docId = useStore(s => s.activeDocId);
  const project = useDoc(projectId ? `project:${projectId}` : null);
  const script = useDoc(docId ? `doc:${docId}` : null);
  const [meta] = useMeta(script?.ydoc);
  const elements = useElementIndex(project?.ydoc);
  const tags = project && elements && meta
    ? scriptWithElementNames(project.ydoc, { meta, blocks: [] }).meta.tags || []
    : [];
  const names = new Map(tags.filter(t => t.element || t.elementId).map(t => [t.id, t.name]));
  return <TagsPane
    initialCategory="Props"
    categories={BREAKDOWN_CATEGORIES}
    heading="Tagger · breakdown"
    action={<button className="link" onClick={() => docId && openView({ kind: 'breakdown.sheet', payload: { docId } })}>Breakdown</button>}
    names={names}
    categoryLabel={category => BREAKDOWN_CATEGORIES.find(c => c.id === categoryOf(category))?.label || category || ''}
  />;
}
