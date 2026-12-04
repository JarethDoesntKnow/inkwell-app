import type { ViewContext } from '../../core/modules/api.js';
import { EntityPage } from './EntityPage.js';
export default function View({ payload }: ViewContext<{ ref: string }>) { return <EntityPage nodeId={payload.ref} />; }
