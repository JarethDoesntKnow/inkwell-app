import { collectCarried } from '@inkwell/shared/kernel';
import { backupFields, backupFiles, backupManifest } from '../../core/modules/data.js';
import { zipSync, strToU8 } from 'fflate';
import * as Y from 'yjs';
import { writeFdx } from '@inkwell/shared/modules/transfer';
import { writeFountain, writeJson } from '@inkwell/shared/modules/transfer';
import { ydocToScript } from '@inkwell/shared/kernel';
import { db, type DocumentRow, type ProjectRow } from '../../db.js';
import { readDoc } from '../../collab.js';
import { loadState } from '../../kernel/sync/updates.js';
import { jsonText, readMapJson, readMind, toSafeJson } from '../../safeJson.js';

function safeName(s: string): string {
  return s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim().slice(0, 80) || 'untitled';
}

/** Build a zip with every document of the given projects in open formats plus raw Yjs state. */
export function buildArchive(projects: ProjectRow[], extra: Record<string, unknown> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const index: unknown[] = [];
  const warnings: { project: string; document: string; codec: string; message: string }[] = [];
  for (const p of projects) {
    const dir = `${safeName(p.name)}-${p.id}`;
    const docs = db.prepare('SELECT * FROM documents WHERE project_id = ? AND deleted = 0 ORDER BY sort').all(p.id) as DocumentRow[];
    const members = db.prepare('SELECT u.email, u.name, m.role FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ?').all(p.id);
    const pdb = readDoc(`project:${p.id}`);
    files[`${dir}/project.json`] = strToU8(
      jsonText({ id: p.id, name: p.name, createdAt: p.created_at, members, documents: docs.map((d) => ({ id: d.id, name: d.name, kind: d.kind, parent: d.parent_id })), characters: readMapJson(pdb.getMap('characters')), locations: readMapJson(pdb.getMap('locations')), ...backupFields({ project: pdb }) }, 2),
    );
    for (const [path, data] of Object.entries(backupFiles({ project: pdb, projectId: p.id }, undefined, (codec, error) => {
      warnings.push({ project: p.id, document: 'project', codec, message: (error as Error)?.message || 'Module backup skipped' });
    }))) files[`${dir}/${path}`] = data;
    const chat = toSafeJson(readDoc(`chat:${p.id}`).getArray('messages')) as unknown[];
    if (chat.length) files[`${dir}/chat.json`] = strToU8(jsonText(chat, 2));
    for (const d of docs) {
      if (d.kind === 'folder') continue;
      const base = `${dir}/${safeName(d.name)}-${d.id}`;
      const ydoc = readDoc(`doc:${d.id}`);
      const raw = loadState(`doc:${d.id}`) || Y.encodeStateAsUpdate(ydoc);
      files[`${base}.ydoc`] = raw;
      if (d.kind === 'script') {
        const s = ydocToScript(ydoc);
        files[`${base}.fountain`] = strToU8(writeFountain(s));
        // JSON and Final Draft carry module data kept in the project; one corrupt module must not break server backups
        const carried = collectCarried({ project: pdb, docId: d.id, script: s }, false, (codec, error) => {
          warnings.push({ project: p.id, document: d.id, codec: codec.id, message: (error as Error)?.message || 'Module data skipped' });
        });
        files[`${base}.fdx`] = strToU8(writeFdx(carried));
        files[`${base}.json`] = strToU8(writeJson(carried));
        for (const [path, data] of Object.entries(backupFiles({ project: pdb, docId: d.id, script: s }, undefined, (codec, error) => {
          warnings.push({ project: p.id, document: d.id, codec, message: (error as Error)?.message || 'Module backup skipped' });
        }))) files[`${base}.${path}`] = data;
      } else if (d.kind === 'notes') files[`${base}.md`] = strToU8(ydoc.getText('md').toString());
      else if (d.kind === 'mindmap') files[`${base}.mindmap.json`] = strToU8(jsonText(readMind(ydoc), 2));
      const comments = readMapJson(readDoc(`comments:${d.id}`).getMap('threads'));
      if (Object.keys(comments).length) files[`${base}.comments.json`] = strToU8(jsonText(comments, 2));
      index.push({ project: p.name, document: d.name, kind: d.kind, path: base });
    }
  }
  files['inkwell-backup.json'] = strToU8(jsonText({ app: 'inkwell', version: 1, modules: backupManifest(), createdAt: new Date().toISOString(), index, ...(warnings.length ? { warnings } : {}), ...extra }, 2));
  return zipSync(files, { level: 6 });
}
