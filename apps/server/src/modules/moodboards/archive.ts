import * as Y from 'yjs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { HTTPException } from 'hono/http-exception';
import { collectProductionGarbage, plainObject } from '@inkwell/shared/kernel';
import {
  collectMoodBoards, moodAssetIds, moodRestoreScope, parseMoodBoardsArchive, remapMoodArchive, restoreMoodBoardsArchive,
} from '@inkwell/shared/modules/moodboards';
import { advanceDocumentGeneration, notifyDocumentReplacement, saveState } from '../../collab.js';
import type { UserRow } from '../../db.js';
import type { ServerServices } from '../../core/modules/api.js';
import { portableMedia, readProjectMediaBytes } from '../production-media/index.js';

export const moodArchiveLimit = 100 * 1024 * 1024;
type AssetEntry = { id: string; mime: string; size: number; width: number; height: number; sha256: string; data: string; filename?: string };
const invalid = () => new HTTPException(422, { message: 'Choose a valid Mood Boards ZIP archive from this project.' });

export function moodArchive(services: ServerServices, doc: Y.Doc, projectId: string) {
  const assets = portableMedia(services.db), boards = collectMoodBoards(doc);
  const files = Object.create(null) as Record<string, Uint8Array>;
  const manifest: Omit<AssetEntry, 'data'>[] = [];
  const missing: string[] = [];
  let total = 0;
  for (const id of moodAssetIds(boards)) {
    if (!readProjectMediaBytes(services.db, projectId, id, 'full') ||
      !readProjectMediaBytes(services.db, projectId, id, 'thumb')) {
      missing.push(id);
      continue;
    }
    let collected: { assets: AssetEntry[] };
    try {
      collected = assets.collect(projectId, new Set([id])) as { assets: AssetEntry[] };
    } catch (error) {
      if (error instanceof HTTPException && error.status === 413) throw error;
      missing.push(id);
      continue;
    }
    const [{ data, ...entry }] = collected.assets;
    total += entry.size;
    if (total > moodArchiveLimit) throw new HTTPException(413, { message: 'Mood Boards ZIP exceeds 100 MiB.' });
    manifest.push(entry);
    files['images/' + id + '.webp'] = Buffer.from(data, 'base64');
  }
  files['mood-boards.json'] = strToU8(JSON.stringify({ version: 1, projectId, boards, manifest, missing }));
  if (total + files['mood-boards.json'].length > moodArchiveLimit) throw new HTTPException(413, { message: 'Mood Boards ZIP exceeds 100 MiB.' });
  return zipSync(files, { level: 0 });
}

function parseZip(bytes: Uint8Array, projectId: string) {
  let size = 0;
  const names = new Set<string>();
  try {
    const files = unzipSync(bytes, { filter(entry) {
      size += entry.originalSize;
      if (size > moodArchiveLimit) throw new HTTPException(413, { message: 'Mood Boards ZIP exceeds 100 MiB.' });
      if (names.has(entry.name) || names.size > 10_001 ||
        (entry.name !== 'mood-boards.json' && !/^images\/[a-f0-9-]{36}\.webp$/.test(entry.name))) throw invalid();
      names.add(entry.name);
      return true;
    } });
    const raw: unknown = JSON.parse(strFromU8(files['mood-boards.json']));
    if (!plainObject(raw) || raw.version !== 1 || raw.projectId !== projectId || Object.keys(raw).length !== 5 ||
      !Array.isArray(raw.manifest) || !Array.isArray(raw.missing)) throw invalid();
    const boards = parseMoodBoardsArchive(raw.boards), assetIds = moodAssetIds(boards);
    const seen = new Set<string>();
    const assets = raw.manifest.map(entry => {
      if (!plainObject(entry) || Object.keys(entry).length !== 6 + Number(Object.hasOwn(entry, 'filename')) || typeof entry.id !== 'string' || !assetIds.has(entry.id) ||
        seen.has(entry.id)) throw invalid();
      seen.add(entry.id);
      const file = files['images/' + entry.id + '.webp'];
      if (!file || file.length !== entry.size) throw invalid();
      return { ...entry, data: Buffer.from(file).toString('base64') };
    });
    if (names.size !== seen.size + 1) throw invalid();
    const supplied = new Set(seen);
    for (const id of raw.missing) {
      if (typeof id !== 'string' || !assetIds.has(id) || seen.has(id)) throw invalid();
      seen.add(id);
    }
    if (seen.size !== assetIds.size) throw invalid();
    return { boards, supplied, bundle: { version: 1, assets } };
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw invalid();
  }
}

export async function restoreMoodZip(services: ServerServices, projectId: string, user: UserRow,
  check: () => void, bytes: Uint8Array) {
  const { boards, supplied, bundle } = parseZip(bytes, projectId);
  const assets = await portableMedia(services.db).prepare(projectId, supplied, bundle);
  check();
  const name = 'project:' + projectId;
  await services.withDoc(name, user, live => {
    check();
    const staged = new Y.Doc({ gcFilter: collectProductionGarbage });
    let committed = false;
    try {
      Y.applyUpdate(staged, Y.encodeStateAsUpdate(live));
      restoreMoodBoardsArchive(staged, remapMoodArchive(boards, {
        asset: id => assets.ids.get(id) ?? id, record: id => id, target: target => target,
      }));
      const diff = Y.encodeStateAsUpdate(staged, Y.encodeStateVector(live));
      const generation = services.db.transaction(() => {
        assets.store();
        services.db.prepare('UPDATE mood_board_grants SET revoked_at = ? WHERE project_id = ? AND revoked_at IS NULL').run(Date.now(), projectId);
        saveState(name, staged);
        return advanceDocumentGeneration(name, moodRestoreScope);
      }).immediate();
      committed = true;
      Y.applyUpdate(live, diff);
      notifyDocumentReplacement(name, generation);
    } finally {
      if (!committed) assets.cleanup();
      staged.destroy();
    }
  });
}
