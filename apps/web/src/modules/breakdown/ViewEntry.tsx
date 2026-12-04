import type { ViewContext } from '../../core/modules/api.js';
import { BreakdownView } from './BreakdownView.js';
export default function View({ payload }: ViewContext<{ docId: string }>) { return <BreakdownView docId={payload.docId} />; }
