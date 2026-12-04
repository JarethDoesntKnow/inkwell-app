import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { unzipSync, strFromU8 } from "fflate";
import { replaceScriptInYdoc, ydocToScript } from "@inkwell/shared/kernel";
import { parseFountain } from "@inkwell/shared/modules/transfer";
import { anchorShot, productionText, shotSources } from "@inkwell/shared/modules/shot-list";
import {
  createFrame,
  projectStoryboard,
  setFrameDeleted,
} from "@inkwell/shared/modules/storyboard";

const temporary = mkdtempSync(join(tmpdir(), "inkwell-qa-sb2a-server-"));
let app: typeof import("../src/index.js")["app"];
let database: typeof import("../src/db.js")["db"];
let readDoc: typeof import("../src/collab.js")["readDoc"];
let withDoc: typeof import("../src/collab.js")["withDoc"];
let ownerCookie = "";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const extractPdfText = (bytes: Uint8Array) =>
  execFileSync("pdftotext", ["-raw", "-", "-"], { input: Buffer.from(bytes), encoding: "utf8" });

const postJson = (body: unknown, cookie = ownerCookie) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});
const getReq = (cookie = ownerCookie) => ({
  method: "GET",
  headers: cookie ? { Cookie: cookie } : {},
});

async function makePng(width: number, height: number, color: string) {
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer());
}

async function uploadMedia(pid: string, bytes: Uint8Array, docId: string) {
  const form = new FormData();
  form.set("docId", docId);
  form.set("file", new File([new Uint8Array(bytes)], "panel.png", { type: "image/png" }));
  const res = await app.request(`/api/projects/${pid}/production-media`, {
    method: "POST",
    headers: { Cookie: ownerCookie },
    body: form,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { assetId: string };
}

async function createScript(name: string) {
  const res = await app.request("/api/projects", postJson({ name }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  const pid = body.project.id;
  const docId = body.project.documents.find(d => d.kind === "script")!.id;
  const script = parseFountain([
    "INT. STAGE - DAY",
    "",
    "Lights flicker on.",
    "",
    "Elena checks the mark.",
  ].join("\n"));
  await withDoc("doc:" + docId, null, doc => {
    replaceScriptInYdoc(doc, script);
  });
  return { pid, docId };
}

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", temporary);
  vi.stubEnv("DB_FILE", join(temporary, "qa-sb2a.sqlite"));
  vi.stubEnv("BACKUP_ENABLED", "0");
  ({ app } = await import("../src/index.js"));
  ({ db: database } = await import("../src/db.js"));
  ({ readDoc, withDoc } = await import("../src/collab.js"));
  const setup = await app.request("/api/setup", postJson({
    name: "QA2A",
    email: "qa2a@test.local",
    password: "Password123!",
  }, ""));
  expect(setup.status).toBe(200);
  ownerCookie = setup.headers.get("set-cookie")!.split(";")[0];
});

afterAll(() => {
  try { database?.close(); } catch {}
  rmSync(temporary, { recursive: true, force: true });
});

describe("qa-sb2a server restore, backups and recovery probes", () => {
  test("restoring an earlier zero-frame JSON export clears frames added after the export", async () => {
    const { pid, docId } = await createScript("Zero-frame restore");
    let shotId = "";
    const scriptDoc = readDoc("doc:" + docId);
    const source = shotSources(ydocToScript(scriptDoc));
    scriptDoc.destroy();
    const scene = source.scenes[0];
    await withDoc("project:" + pid, null, project => {
      shotId = anchorShot(project, docId, source, [scene.lineIds[0]], () => false, { title: "Opening shot" });
    });

    // Export BEFORE any storyboard frames exist.
    const beforeRes = await app.request(`/api/docs/${docId}/export/json`, getReq());
    expect(beforeRes.status).toBe(200);
    const beforeBytes = new Uint8Array(await beforeRes.arrayBuffer());

    // Now add a storyboard frame after the backup.
    await withDoc("project:" + pid, null, project => {
      createFrame(project, docId, shotId, { caption: "Added after backup" });
    });

    // Restore the earlier zero-frame backup in place.
    const form = new FormData();
    form.set("file", new File([beforeBytes], "before-frames.json", { type: "application/json" }));
    const restoreRes = await app.request(`/api/docs/${docId}/import?mode=restore`, {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: form,
    });
    expect(restoreRes.status).toBe(200);

    const projectDoc = readDoc("project:" + pid);
    const afterScript = readDoc("doc:" + docId);
    try {
      const projection = projectStoryboard(projectDoc, docId, shotSources(ydocToScript(afterScript)));
      expect(projection.active).toEqual([]);
      expect(projection.recovery).toEqual([]);
    } finally {
      projectDoc.destroy();
      afterScript.destroy();
    }
  });

  test("server backup ZIP contains storyboard frame image bytes and matches SHA-256", async () => {
    const { pid, docId } = await createScript("Backup bytes");
    const png = await makePng(96, 54, "#245580");
    const { assetId } = await uploadMedia(pid, png, docId);
    const mediaRes = await app.request(`/api/projects/${pid}/production-media/${assetId}?variant=full`, getReq());
    expect(mediaRes.status).toBe(200);
    const fullWebp = new Uint8Array(await mediaRes.arrayBuffer());

    const scriptDoc = readDoc("doc:" + docId);
    const source = shotSources(ydocToScript(scriptDoc));
    scriptDoc.destroy();
    const scene = source.scenes[0];
    await withDoc("project:" + pid, null, project => {
      const shotId = anchorShot(project, docId, source, [scene.lineIds[0]], () => false, { title: "Hero frame" });
      createFrame(project, docId, shotId, { assetId, caption: "Blue frame", alt: "Blue 16:9 panel" });
    });

    const runRes = await app.request("/api/admin/backups", postJson({}));
    expect(runRes.status).toBe(200);
    const { file } = (await runRes.json()) as { file: string };
    const backupRes = await app.request(`/api/admin/backups/${encodeURIComponent(file)}`, getReq());
    expect(backupRes.status).toBe(200);
    const archive = unzipSync(new Uint8Array(await backupRes.arrayBuffer()));
    const manifestEntry = Object.entries(archive).find(([name]) => name.includes(pid) && name.endsWith("/media/manifest.json"));
    expect(manifestEntry).toBeDefined();
    const manifest = JSON.parse(strFromU8(manifestEntry![1])) as Array<{
      assetId: string; path: string; thumbnail: string; sha256: string; bytes: number;
    }>;
    const item = manifest.find(entry => entry.assetId === assetId);
    expect(item).toBeDefined();
    expect(item!.sha256).toBe(sha256(fullWebp));
    const fullEntry = Object.entries(archive).find(([name]) => name.includes(pid) && name.endsWith("/" + item!.path));
    const thumbEntry = Object.entries(archive).find(([name]) => name.includes(pid) && name.endsWith("/" + item!.thumbnail));
    expect(fullEntry).toBeDefined();
    expect(thumbEntry).toBeDefined();
    expect(fullEntry![1]).toEqual(fullWebp);
    expect(thumbEntry![1].byteLength).toBeGreaterThan(0);
  });

  test("importing storyboard JSON without shot-list data or missing asset bytes fails atomically with 422", async () => {
    const { pid, docId } = await createScript("Atomic reject");
    const png = await makePng(64, 36, "#993322");
    const { assetId } = await uploadMedia(pid, png, docId);
    const scriptDoc = readDoc("doc:" + docId);
    const source = shotSources(ydocToScript(scriptDoc));
    scriptDoc.destroy();
    const scene = source.scenes[0];
    await withDoc("project:" + pid, null, project => {
      const shotId = anchorShot(project, docId, source, [scene.lineIds[0]], () => false, { title: "Atomic shot" });
      createFrame(project, docId, shotId, { assetId, caption: "Red panel" });
    });

    const exportedRes = await app.request(`/api/docs/${docId}/export/json`, getReq());
    expect(exportedRes.status).toBe(200);
    const exportedJson = await exportedRes.json();

    const targetRes = await app.request("/api/projects", postJson({ name: "Clean target" }));
    expect(targetRes.status).toBe(200);
    const targetPid = ((await targetRes.json()) as { project: { id: string } }).project.id;

    // 1. Strip shot-list extension while keeping storyboard frames -> 422, no new document created.
    const noShots = structuredClone(exportedJson);
    const noShotsMeta = (noShots.document ?? noShots).meta;
    delete noShotsMeta.extensions?.modules?.["shot-list.entries"];
    delete noShotsMeta.shotList;
    const formNoShots = new FormData();
    formNoShots.set("file", new File([JSON.stringify(noShots)], "no-shots.json", { type: "application/json" }));
    const r1 = await app.request(`/api/projects/${targetPid}/import`, {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: formNoShots,
    });
    expect(r1.status).toBe(422);

    // 2. Strip embedded media assets while keeping assetId reference -> 422, no new document created.
    const noAssets = structuredClone(exportedJson);
    const noAssetsMeta = (noAssets.document ?? noAssets).meta;
    delete noAssetsMeta.inkwellAssets;
    const formNoAssets = new FormData();
    formNoAssets.set("file", new File([JSON.stringify(noAssets)], "no-assets.json", { type: "application/json" }));
    const r2 = await app.request(`/api/projects/${targetPid}/import`, {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: formNoAssets,
    });
    expect(r2.status).toBe(422);

    // Target project should still only have its single initial document.
    const projectRes = await app.request(`/api/projects/${targetPid}`, getReq());
    expect(projectRes.status).toBe(200);
    const { project } = (await projectRes.json()) as { project: { documents: unknown[] } };
    expect(project.documents).toHaveLength(1);
  });

  test("duplicating a project preserves a text-only incomplete recovery frame", async () => {
    const { pid, docId } = await createScript("Duplicate text-only recovery");
    const orphanId = crypto.randomUUID();
    const scriptDoc = readDoc("doc:" + docId);
    const source = shotSources(ydocToScript(scriptDoc));
    scriptDoc.destroy();
    const scene = source.scenes[0];
    await withDoc("project:" + pid, null, project => {
      const shotId = anchorShot(project, docId, source, [scene.lineIds[0]], () => false, { title: "Owner" });
      createFrame(project, docId, shotId, { caption: "Normal frame" });
      productionText(project, "frameCaption", docId, orphanId)!.insert(0, "Peer orphan caption");
    });

    const dupRes = await app.request(`/api/projects/${pid}/duplicate`, postJson({ name: "Dup copy" }));
    expect(dupRes.status).toBe(200);
    const { project: copy } = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
    const copyDocId = copy.documents.find(d => d.kind === "script")!.id;
    const copyProjectDoc = readDoc("project:" + copy.id);
    const copyScriptDoc = readDoc("doc:" + copyDocId);
    try {
      const projection = projectStoryboard(copyProjectDoc, copyDocId, shotSources(ydocToScript(copyScriptDoc)));
      expect(projection.active.map(f => f.caption)).toEqual(["Normal frame"]);
      expect(projection.recovery.map(f => f.caption)).toContain("Peer orphan caption");
    } finally {
      copyProjectDoc.destroy();
      copyScriptDoc.destroy();
    }
  });

  test("recovery PDF summary agrees with active shot and frame counts when deleted frame exists on empty active shot", async () => {
    const { pid, docId } = await createScript("Recovery PDF counts");
    const scriptDoc = readDoc("doc:" + docId);
    const source = shotSources(ydocToScript(scriptDoc));
    scriptDoc.destroy();
    const scene = source.scenes[0];
    await withDoc("project:" + pid, null, project => {
      const shotId = anchorShot(project, docId, source, [scene.lineIds[0]], () => false, { title: "Only shot" });
      const frameId = createFrame(project, docId, shotId, { caption: "Deleted frame caption" });
      setFrameDeleted(project, docId, frameId, true);
    });

    const activeRes = await app.request(`/api/docs/${docId}/storyboard/pdf`, getReq());
    expect(activeRes.status).toBe(200);
    const activeText = extractPdfText(new Uint8Array(await activeRes.arrayBuffer()));
    expect(activeText).toContain("1 shot / 0 frames / 0 blank / 1 empty shot");

    const recRes = await app.request(`/api/docs/${docId}/storyboard/pdf?recovery=true`, getReq());
    expect(recRes.status).toBe(200);
    const recText = extractPdfText(new Uint8Array(await recRes.arrayBuffer()));
    // Active shot has 0 active frames and 1 deleted frame in recovery; summary should not contradict itself
    // by saying "1 shot / 1 frame / 1 blank / 1 empty shot".
    expect(recText).not.toContain("1 shot / 1 frame / 1 blank / 1 empty shot");
  });
});
