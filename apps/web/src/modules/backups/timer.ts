import { collectCarried } from '@inkwell/shared/kernel';
import { ydocToScript } from '@inkwell/shared/kernel';
import type { AppEffectContext } from '../../core/modules/api.js';
import { captureBackupAssets } from './backupAssets.js';
import { listLocalBackups, saveLocalBackup } from './localBackups.js';

export function startLocalBackups({ getState, allConnections }: AppEffectContext) {
  const running = new Set<string>();
  const tick = () => {
    const st = getState();
    const p = st.projects.find((x) => x.id === st.projectId);
    if (!p) return;
    for (const c of allConnections()) {
      if (!c.name.startsWith('doc:') || c.refs <= 0) continue;
      const id = c.name.slice(4);
      const d = p.documents.find((x) => x.id === id);
      if (!d) continue;
      try {
        if (d.kind === 'script') {
          const plain = ydocToScript(c.ydoc);
          if (!plain.blocks.length) continue;
          // the sheet notes and hand-added elements kept in the project travel with the copy
          const project = allConnections().find((x) => x.name === `project:${p.id}`)?.ydoc;
          // an empty block too, so restoring this copy also clears sheet data added later
          const script = project ? collectCarried({ project, docId: id, script: plain }, true, () => {}) : plain;
          const words = script.blocks.reduce((a, b) => a + (b.kind === 'line' ? b.runs.map((r) => r.text).join('').split(/\s+/).filter(Boolean).length : 0), 0);
          if (running.has(id)) continue;
          running.add(id);
          void listLocalBackups(id).then(previous => captureBackupAssets(id, script, previous.find(copy => !copy.incomplete)?.script))
            .then(complete => saveLocalBackup({
              docId: id, docName: d.name, projectId: p.id, projectName: p.name, kind: 'script', words,
              ...(complete ? { script: complete } : { incomplete: 'Some reference images are unavailable. Connect and wait for the next backup.' }),
            })).catch(() => {}).finally(() => running.delete(id));
        } else if (d.kind === 'notes') {
          const md = c.ydoc.getText('md').toString();
          void saveLocalBackup({ docId: id, docName: d.name, projectId: p.id, projectName: p.name, kind: 'notes', words: md.split(/\s+/).filter(Boolean).length, markdown: md }).catch(() => {});
        }
      } catch {
        /* ignore */
      }
    }
  };
  const mins = Math.max(1, getState().prefs.localBackupMinutes || 5);
  const t = setInterval(tick, mins * 60_000);
  const first = setTimeout(tick, 20_000);
  return {
    beforeUnload: tick,
    dispose() {
      clearInterval(t);
      clearTimeout(first);
    },
  };
}
