import { TaggerHost } from '../../core/modules/hosts.js';
import { TagsPane } from './TagsPane.js';

export function TagsSidebar() {
  return <TaggerHost fallback={<TagsPane />} />;
}
