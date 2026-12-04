import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import sharp from "sharp";
import { zipSync, strToU8 } from "fflate";
import { replaceScriptInYdoc } from "@inkwell/shared/kernel";
import { parseFountain } from "@inkwell/shared/modules/transfer";
import { anchorShot, shotSources, textRoot, writeFields } from "@inkwell/shared/modules/shot-list";

const temporary = mkdtempSync(join(tmpdir(), "inkwell-qa-s3b-http-"));
let app: typeof import("../src/index.js")["app"];
let database: typeof import("../src/db.js")["db"];
let saveState: typeof import("../src/collab.js")["saveState"];
let advanceDocumentGeneration: typeof import("../src/collab.js")["advanceDocumentGeneration"];

let ownerCookie = "";
let viewerCookie = "";
let commenterCookie = "";
let outsiderCookie = "";
let projectId = "";
let otherProjectId = "";
let scriptA = "";
let scriptB = "";
let otherScript = "";
let notesDoc = "";

const postJson = (body: unknown, cookie = ownerCookie) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});

const getReq = (cookie = ownerCookie) => ({
  method: "GET",
  headers: cookie ? { Cookie: cookie } : {},
});

const png = (color: { r: number; g: number; b: number } = { r: 220, g: 120, b: 40 }) =>
  sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).png().toBuffer();

function uploadMedia(
  pid: string,
  bytes: Uint8Array,
  opts: { cookie?: string; docId?: string; mime?: string; key?: string; extra?: [string, string][] } = {},
) {
  const form = new FormData();
  if (opts.docId !== undefined) form.set("docId", opts.docId);
  form.set("file", new File([new Uint8Array(bytes)], "ref.png", { type: opts.mime ?? "image/png" }));
  for (const [k, v] of opts.extra ?? []) form.append(k, v);
  const headers = new Headers();
  if (opts.cookie ?? ownerCookie) headers.set("Cookie", opts.cookie ?? ownerCookie);
  if (opts.key !== undefined) headers.set("Idempotency-Key", opts.key);
  return app.request(`/api/projects/${pid}/production-media`, { method: "POST", headers, body: form });
}

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", temporary);
  vi.stubEnv("DB_FILE", join(temporary, "qa-s3b.sqlite"));
  vi.stubEnv("BACKUP_ENABLED", "0");
  ({ app } = await import("../src/index.js"));
  ({ db: database } = await import("../src/db.js"));
  ({ saveState, advanceDocumentGeneration } = await import("../src/collab.js"));

  const setup = await app.request("/api/setup", postJson({ name: "Owner", email: "owner@s3b.test", password: "Password123!" }, ""));
  expect(setup.status).toBe(200);
  ownerCookie = setup.headers.get("set-cookie")!.split(";")[0];

  const signup = async (name: string, email: string) => {
    const res = await app.request("/api/auth/signup", postJson({ name, email, password: "Password123!" }, ""));
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!.split(";")[0];
    const { user } = (await res.json()) as { user: { id: string } };
    return { cookie, id: user.id };
  };

  const viewer = await signup("Viewer", "viewer@s3b.test");
  const commenter = await signup("Commenter", "commenter@s3b.test");
  const outsider = await signup("Outsider", "outsider@s3b.test");
  viewerCookie = viewer.cookie;
  commenterCookie = commenter.cookie;
  outsiderCookie = outsider.cookie;

  const p1 = await app.request("/api/projects", postJson({ name: "Project One" }));
  const p1Body = (await p1.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  projectId = p1Body.project.id;
  scriptA = p1Body.project.documents.find(d => d.kind === "script")!.id;

  const d2 = await app.request(`/api/projects/${projectId}/docs`, postJson({ name: "Script B", kind: "script" }));
  scriptB = ((await d2.json()) as { document: { id: string } }).document.id;
  const dn = await app.request(`/api/projects/${projectId}/docs`, postJson({ name: "Notes", kind: "notes" }));
  notesDoc = ((await dn.json()) as { document: { id: string } }).document.id;

  database.prepare("INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)").run(projectId, viewer.id, "viewer", Date.now());
  database.prepare("INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)").run(projectId, commenter.id, "commenter", Date.now());

  const p2 = await app.request("/api/projects", postJson({ name: "Project Two" }, outsiderCookie));
  const p2Body = (await p2.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  otherProjectId = p2Body.project.id;
  otherScript = p2Body.project.documents.find(d => d.kind === "script")!.id;
});

afterAll(() => {
  database?.close();
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});

test("sync-replacements enforces authorization, project password lock, viewer scoping, and handles malformed since without 500", async () => {
  const url = (q = "") => `/api/projects/${projectId}/sync-replacements${q}`;

  // Unauthenticated -> 401
  expect((await app.request(url(), getReq(""))).status).toBe(401);
  // Non-member -> 403
  expect((await app.request(url(), getReq(outsiderCookie))).status).toBe(403);
  // Unknown project -> 404
  expect((await app.request("/api/projects/does-not-exist/sync-replacements", getReq(ownerCookie))).status).toBe(404);

  // Initial state: generation 0, empty replacedDocs for owner and viewer
  for (const cookie of [ownerCookie, viewerCookie]) {
    const res = await app.request(url("?since=0"), getReq(cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generation: "0", replacedDocs: [] });
  }

  // Advance project generation for scriptA, then scriptB
  const g1 = advanceDocumentGeneration("project:" + projectId, scriptA);
  const g2 = advanceDocumentGeneration("project:" + projectId, scriptB);
  // Advance another project too — must never leak into projectId
  advanceDocumentGeneration("project:" + otherProjectId, otherScript);

  const ownerFrom0 = await app.request(url("?since=0"), getReq(ownerCookie));
  expect(ownerFrom0.status).toBe(200);
  expect(await ownerFrom0.json()).toEqual({ generation: g2, replacedDocs: [scriptA, scriptB] });

  const viewerFromG1 = await app.request(url(`?since=${encodeURIComponent(g1)}`), getReq(viewerCookie));
  expect(viewerFromG1.status).toBe(200);
  const viewerBody = (await viewerFromG1.json()) as { generation: string; replacedDocs: string[] };
  expect(viewerBody).toEqual({ generation: g2, replacedDocs: [scriptB] });
  expect(viewerBody.replacedDocs).not.toContain(otherScript);

  // Malformed since values must never 500 and must fail closed (replacedDocs: null)
  const malformedSince = [
    "",
    "not-a-generation",
    "null",
    "undefined",
    "__proto__",
    "\x27 OR 1=1 --",
    "../../../etc/passwd",
    "%00",
    "x".repeat(8192),
  ];
  for (const since of malformedSince) {
    const res = await app.request(url(`?since=${encodeURIComponent(since)}`), getReq(ownerCookie));
    expect(res.status, `since=${since.slice(0, 32)}`).toBe(200);
    const body = (await res.json()) as { generation: string; replacedDocs: unknown };
    expect(body.generation).toBe(g2);
    expect(body.replacedDocs).toBeNull();
  }
  // Duplicate query parameter
  const dup = await app.request(url("?since=bogus&since=0"), getReq(ownerCookie));
  expect(dup.status).toBe(200);
  expect(((await dup.json()) as { replacedDocs: unknown }).replacedDocs).toBeNull();

  // Password-locked project must return 423 to non-owner until unlocked
  const lockRes = await app.request(`/api/projects/${projectId}`, { ...postJson({ password: "secret-project-pass" }), method: "PATCH" });
  expect(lockRes.status).toBe(200);
  expect((await app.request(url("?since=0"), getReq(viewerCookie))).status).toBe(423);
  expect((await app.request(url("?since=0"), getReq(ownerCookie))).status).toBe(200);
  const unlockRes = await app.request(`/api/projects/${projectId}/unlock`, postJson({ password: "secret-project-pass" }, viewerCookie));
  expect(unlockRes.status).toBe(200);
  expect((await app.request(url("?since=0"), getReq(viewerCookie))).status).toBe(200);
  // Remove password so subsequent tests run cleanly
  expect((await app.request(`/api/projects/${projectId}`, { ...postJson({ password: "" }), method: "PATCH" })).status).toBe(200);
});

test("S13: viewer, commenter, and outsider roles are refused on mutation routes while viewer can read media and exports", async () => {
  const bytes = await png();
  const ownerUpload = await uploadMedia(projectId, bytes, { docId: scriptA, key: "role-seed-1" });
  expect(ownerUpload.status).toBe(201);
  const { assetId } = (await ownerUpload.json()) as { assetId: string };

  for (const cookie of [viewerCookie, commenterCookie, outsiderCookie]) {
    expect((await uploadMedia(projectId, bytes, { cookie, docId: scriptA })).status).toBe(403);
    expect((await app.request(`/api/projects/${projectId}/share-links`, getReq(cookie))).status).toBe(403);
    expect((await app.request(`/api/projects/${projectId}/share-links`, postJson({ kind: "shot-list", docId: scriptA }, cookie))).status).toBe(403);
    expect((await app.request(`/api/projects/${projectId}/share-links/some-token`, { method: "DELETE", headers: { Cookie: cookie } })).status).toBe(403);
    expect((await app.request(`/api/docs/${scriptA}/release-orphan-lock`, postJson({ lineId: "any" }, cookie))).status).toBe(403);
    const importForm = new FormData();
    importForm.set("file", new File(["INT. ROOM - DAY\n\nHi."], "test.fountain", { type: "text/plain" }));
    expect((await app.request(`/api/docs/${scriptA}/import?mode=merge`, { method: "POST", headers: { Cookie: cookie }, body: importForm })).status).toBe(403);
  }

  // Viewer CAN read project media and CSV/PDF exports; outsider CANNOT
  expect((await app.request(`/api/projects/${projectId}/production-media/${assetId}`, getReq(viewerCookie))).status).toBe(200);
  expect((await app.request(`/api/projects/${projectId}/production-media/${assetId}`, getReq(outsiderCookie))).status).toBe(403);
  expect((await app.request(`/api/docs/${scriptA}/shot-list/csv`, getReq(viewerCookie))).status).toBe(200);
  expect((await app.request(`/api/docs/${scriptA}/shot-list/pdf`, getReq(viewerCookie))).status).toBe(200);
  expect((await app.request(`/api/docs/${scriptA}/shot-list/csv`, getReq(outsiderCookie))).status).toBe(403);
});

test("S14 + S8: public share and media URLs expose only active allowed shots, enforce headers, deny revocation/expiry/cross-scope, and stay safe under hostile shot data", async () => {
  const bytes = await png();
  const up = async (pid: string, did: string, cookie: string, key: string) => {
    const r = await uploadMedia(pid, bytes, { docId: did, cookie, key });
    expect(r.status).toBe(201);
    return ((await r.json()) as { assetId: string }).assetId;
  };
  const activeAsset = await up(projectId, scriptA, ownerCookie, "share-active");
  const deletedShotAsset = await up(projectId, scriptA, ownerCookie, "share-deleted-shot");
  const removedAttachAsset = await up(projectId, scriptA, ownerCookie, "share-removed-attach");
  const omittedSceneAsset = await up(projectId, scriptA, ownerCookie, "share-omitted-scene");
  const unattachedAsset = await up(projectId, scriptA, ownerCookie, "share-unattached");
  const scriptBAsset = await up(projectId, scriptB, ownerCookie, "share-script-b");
  const otherProjAsset = await up(otherProjectId, otherScript, outsiderCookie, "share-other-proj");

  // Populate scriptA with two scenes (second omitted) and scriptB with one scene
  const parsedA = parseFountain("INT. ACTIVE SCENE - DAY\n\nHero enters.\n\nEXT. OMITTED SCENE - NIGHT\n\nHidden line.");
  const srcA = shotSources(parsedA);
  const scene2Id = srcA.scenes[1].id;
  const s1Lines = [...srcA.printable.entries()].filter(([, l]) => l.sceneId === srcA.scenes[0].id).map(([id]) => id);
  const s2Lines = [...srcA.printable.entries()].filter(([, l]) => l.sceneId === scene2Id).map(([id]) => id);
  for (const blk of parsedA.blocks) {
    if (blk.kind === "line" && blk.id === scene2Id) blk.omitted = true;
  }
  const docAY = new Y.Doc();
  replaceScriptInYdoc(docAY, parsedA);
  saveState("doc:" + scriptA, docAY);

  const parsedB = parseFountain("INT. SCRIPT B - DAY\n\nOther script line.");
  const srcB = shotSources(parsedB);
  const docBY = new Y.Doc();
  replaceScriptInYdoc(docBY, parsedB);
  saveState("doc:" + scriptB, docBY);

  const projectY = new Y.Doc();
  const sActive = anchorShot(projectY, scriptA, srcA, [s1Lines[1]], () => false, { title: "Active Shot" });
  const sDeleted = anchorShot(projectY, scriptA, srcA, [s1Lines[1]], () => false, { title: "Deleted Shot" });
  const sOmitted = anchorShot(projectY, scriptA, srcA, [s2Lines[1]], () => false, { title: "Omitted Shot" });
  const sOtherScript = anchorShot(projectY, scriptB, srcB, [[...srcB.printable.keys()][1]], () => false, { title: "Script B Shot" });

  const attActive = crypto.randomUUID();
  const attRemoved = crypto.randomUUID();
  const attDeleted = crypto.randomUUID();
  const attOmitted = crypto.randomUUID();
  const attScriptB = crypto.randomUUID();
  writeFields(projectY, scriptA, [
    ["shotImageFields", attActive, "exists", true],
    ["shotImageFields", attActive, "shotId", sActive],
    ["shotImageFields", attActive, "assetId", activeAsset],
    ["shotImageFields", attActive, "position", "a0"],
    ["shotImageFields", attRemoved, "exists", true],
    ["shotImageFields", attRemoved, "shotId", sActive],
    ["shotImageFields", attRemoved, "assetId", removedAttachAsset],
    ["shotImageFields", attRemoved, "position", "a1"],
    ["shotImageFields", attRemoved, "deleted", true],
    ["shotFields", sDeleted, "deleted", true],
    ["shotImageFields", attDeleted, "exists", true],
    ["shotImageFields", attDeleted, "shotId", sDeleted],
    ["shotImageFields", attDeleted, "assetId", deletedShotAsset],
    ["shotImageFields", attDeleted, "position", "a0"],
    ["shotImageFields", attOmitted, "exists", true],
    ["shotImageFields", attOmitted, "shotId", sOmitted],
    ["shotImageFields", attOmitted, "assetId", omittedSceneAsset],
    ["shotImageFields", attOmitted, "position", "a0"],
  ]);
  writeFields(projectY, scriptB, [
    ["shotImageFields", attScriptB, "exists", true],
    ["shotImageFields", attScriptB, "shotId", sOtherScript],
    ["shotImageFields", attScriptB, "assetId", scriptBAsset],
    ["shotImageFields", attScriptB, "position", "a0"],
  ]);
  saveState("project:" + projectId, projectY);

  const shareRes = await app.request(`/api/projects/${projectId}/share-links`, postJson({ kind: "shot-list", docId: scriptA, label: "Crew" }));
  expect(shareRes.status).toBe(200);
  const { link } = (await shareRes.json()) as { link: { token: string } };
  const bdShareRes = await app.request(`/api/projects/${projectId}/share-links`, postJson({ kind: "breakdown", docId: scriptA, label: "BD" }));
  expect(bdShareRes.status).toBe(200);
  const bdToken = ((await bdShareRes.json()) as { link: { token: string } }).link.token;

  // Active share resolves ONLY active shot & active image
  const pub = await app.request(`/api/public/share/${link.token}`);
  expect(pub.status).toBe(200);
  expect(pub.headers.get("cache-control")).toBe("no-store");
  expect(pub.headers.get("referrer-policy")).toBe("no-referrer");
  expect(pub.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  const pubData = (await pub.json()) as { data: { shots: { title: string; images: { assetId: string }[] }[] } };
  expect(pubData.data.shots.map(s => s.title)).toEqual(["Active Shot"]);
  expect(pubData.data.shots[0].images.map(i => i.assetId)).toEqual([activeAsset]);

  // Active image full & thumb succeed with strict headers
  for (const variant of ["full", "thumb"]) {
    const imgRes = await app.request(`/api/public/share/${link.token}/media/${activeAsset}?variant=${variant}`);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/webp");
    expect(imgRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(imgRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(imgRes.headers.get("cache-control")).toBe("no-store");
  }

  // Disallowed images, wrong variant, breakdown token, unknown/malformed token -> ALL 404
  for (const blocked of [deletedShotAsset, removedAttachAsset, omittedSceneAsset, unattachedAsset, scriptBAsset, otherProjAsset]) {
    expect((await app.request(`/api/public/share/${link.token}/media/${blocked}`)).status).toBe(404);
  }
  expect((await app.request(`/api/public/share/${link.token}/media/${activeAsset}?variant=original`)).status).toBe(404);
  expect((await app.request(`/api/public/share/${bdToken}/media/${activeAsset}`)).status).toBe(404);
  expect((await app.request("/api/public/share/unknown-token-123456789012")).status).toBe(404);
  expect((await app.request("/api/public/share/short")).status).toBe(404);

  // S8: Hostile/corrupt shot map entries -> public share stays 200 safe, CSV/PDF export returns 422 (never 500)
  projectY.getMap("shotFields").set("not-a-json-key", { v: NaN });
  projectY.getMap("shotFields").set(JSON.stringify([scriptA, sActive, "size", "bad-op"]), { v: "HUGE_INVALID", t: [Date.now() + 999999999, 0], w: "x" });
  projectY.getText(textRoot("shotNotes", scriptA, sActive)).insertEmbed(0, { hostile: true });
  saveState("project:" + projectId, projectY);

  const hostileShare = await app.request(`/api/public/share/${link.token}`);
  expect(hostileShare.status).toBe(200);
  expect((await app.request(`/api/docs/${scriptA}/shot-list/csv`, getReq(ownerCookie))).status).toBe(422);
  expect((await app.request(`/api/docs/${scriptA}/shot-list/pdf`, getReq(ownerCookie))).status).toBe(422);

  // Expired token -> 404
  database.prepare("UPDATE share_links SET expires_at = ? WHERE token = ?").run(Date.now() - 1000, link.token);
  expect((await app.request(`/api/public/share/${link.token}`)).status).toBe(404);
  expect((await app.request(`/api/public/share/${link.token}/media/${activeAsset}`)).status).toBe(404);
  // Restore expiry and test revocation -> 404
  database.prepare("UPDATE share_links SET expires_at = NULL WHERE token = ?").run(link.token);
  expect((await app.request(`/api/projects/${projectId}/share-links/${link.token}`, { method: "DELETE", headers: { Cookie: ownerCookie } })).status).toBe(200);
  expect((await app.request(`/api/public/share/${link.token}`)).status).toBe(404);
  expect((await app.request(`/api/public/share/${link.token}/media/${activeAsset}`)).status).toBe(404);
});

test("S15 + S16: concurrent idempotent uploads store one asset, and malformed inputs across all routes return 4xx and never 500", async () => {
  const bytes = await png({ r: 40, g: 160, b: 220 });
  const idemKey = "concurrent-race-" + crypto.randomUUID();
  const [r1, r2] = await Promise.all([
    uploadMedia(projectId, bytes, { docId: scriptA, key: idemKey }),
    uploadMedia(projectId, bytes, { docId: scriptA, key: idemKey }),
  ]);
  expect(r1.status).toBe(201);
  expect(r2.status).toBe(201);
  const a1 = (await r1.json()) as { assetId: string };
  const a2 = (await r2.json()) as { assetId: string };
  expect(a1.assetId).toBe(a2.assetId);
  const count = (database.prepare("SELECT count(*) AS c FROM production_media WHERE project_id = ? AND upload_key = ?").get(projectId, idemKey) as { c: number }).c;
  expect(count).toBe(1);

  // Malformed media uploads -> strictly 4xx
  const nonMultipart = await app.request(`/api/projects/${projectId}/production-media`, {
    method: "POST", headers: { Cookie: ownerCookie, "Content-Type": "application/json" }, body: "{}",
  });
  expect(nonMultipart.status).toBe(400);
  const brokenMultipart = await app.request(`/api/projects/${projectId}/production-media`, {
    method: "POST", headers: { Cookie: ownerCookie, "Content-Type": "multipart/form-data; boundary=---broken" }, body: "not-valid-multipart",
  });
  expect(brokenMultipart.status).toBe(400);
  expect((await uploadMedia(projectId, bytes, { docId: scriptA, key: "../bad key!" })).status).toBe(400);
  expect((await uploadMedia(projectId, bytes, { docId: scriptA, key: "" })).status).toBe(400);
  expect((await uploadMedia(projectId, bytes, { docId: scriptA, extra: [["extra", "1"]] })).status).toBe(400);
  expect((await uploadMedia(projectId, new Uint8Array(), { docId: scriptA })).status).toBe(400);
  expect((await uploadMedia(projectId, bytes, { docId: notesDoc })).status).toBe(404);
  expect((await uploadMedia(projectId, bytes, { docId: otherScript })).status).toBe(404);
  expect((await uploadMedia(projectId, bytes, { docId: scriptA, mime: "image/jpeg" })).status).toBe(415);
  expect((await uploadMedia(projectId, strToU8("<svg onload=alert(1)/>"), { docId: scriptA, mime: "image/png" })).status).toBe(415);
  expect((await uploadMedia(projectId, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]), { docId: scriptA, mime: "image/png" })).status).toBe(422);
  expect((await app.request(`/api/projects/${projectId}/production-media/not-a-uuid`, getReq(ownerCookie))).status).toBe(404);
  expect((await app.request(`/api/projects/${projectId}/production-media/${a1.assetId}?variant=bad`, getReq(ownerCookie))).status).toBe(404);

  // Malformed share link creation / revocation -> strictly 4xx
  const badJsonShare = await app.request(`/api/projects/${projectId}/share-links`, {
    method: "POST", headers: { Cookie: ownerCookie, "Content-Type": "application/json" }, body: "{not-json",
  });
  expect(badJsonShare.status).toBeGreaterThanOrEqual(400);
  expect(badJsonShare.status).toBeLessThan(500);
  for (const body of [
    [],
    "string",
    { kind: "unknown" },
    { kind: {}, docId: scriptA },
    { kind: "shot-list", docId: scriptA, expiresDays: 0 },
    { kind: "shot-list", docId: scriptA, expiresDays: -5 },
    { kind: "shot-list", docId: scriptA, expiresDays: 99999 },
    { kind: "shot-list", docId: scriptA, expiresDays: "abc" },
    { kind: "shot-list", docId: notesDoc },
    { kind: "shot-list", docId: otherScript },
    { kind: "shot-list", docId: scriptA, resourceId: "unexpected-resource" },
    { kind: "shot-list", docId: {} },
  ]) {
    const r = await app.request(`/api/projects/${projectId}/share-links`, postJson(body));
    expect(r.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    expect(r.status, JSON.stringify(body)).toBeLessThan(500);
  }

  // Malformed shot-list export & transfer import inputs -> strictly 4xx
  expect((await app.request(`/api/docs/${scriptA}/shot-list/xml`, getReq(ownerCookie))).status).toBe(404);
  expect((await app.request(`/api/docs/${notesDoc}/shot-list/csv`, getReq(ownerCookie))).status).toBe(404);
  for (const badMode of ["replace", "overwrite", "", "123"]) {
    const form = new FormData();
    form.set("file", new File(["INT. A - DAY\n\nText."], "x.fountain", { type: "text/plain" }));
    const r = await app.request(`/api/docs/${scriptA}/import?mode=${encodeURIComponent(badMode)}`, {
      method: "POST", headers: { Cookie: ownerCookie }, body: form,
    });
    expect(r.status, `mode=${badMode}`).toBe(400);
  }
  const nonPkgZip = zipSync({ "readme.txt": strToU8("hello") });
  for (const [fname, data] of [
    ["random.zip", nonPkgZip],
    ["corrupt.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])],
    ["binary.bin", new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])],
  ] as const) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(data)], fname, { type: "application/octet-stream" }));
    const r = await app.request(`/api/docs/${scriptA}/import?mode=merge`, {
      method: "POST", headers: { Cookie: ownerCookie }, body: form,
    });
    expect(r.status, fname).toBe(422);
  }
});
