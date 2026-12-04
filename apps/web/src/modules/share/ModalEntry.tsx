import { ShareLinksModal } from './ShareLinks.js';
import type { ShareResource } from './ShareLinks.js';
export default function Modal({ value, onClose }: { value: unknown; onClose(): void }) {
 const resource = (value as { resource: ShareResource }).resource;
 return <ShareLinksModal resource={resource} onClose={onClose} />;
}
