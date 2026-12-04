import { expect, test, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import * as Y from "yjs";
import WebSocket from "ws";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { anchorShot, parseKey, shotSources, writeFields } from "@inkwell/shared/modules/shot-list";
import { createShot, shotProject } from "./fixtures/shots";
import { newUserContext } from "./helpers";

const outDir = process.env.E2E_OUT || "test-results/qa-s3b-out";
const shotSummary = (page: Page) => page.locator(".shot-summary:visible");
const scriptLine = (page: Page, text: string) => page.locator(".pm-script:visible .el").filter({ hasText: text });

async function addMember(owner: Page, browser: Browser, projectId: string, docId: string, role: "editor" | "viewer") {
  const email = `qa-s3b-${role}-${randomUUID()}@example.com`;
  const peer = await newUserContext(browser, role === "editor" ? "Bob Editor" : "Vera Viewer", email);
  const res = await owner.request.post(`/api/projects/${projectId}/members`, { data: { email, role } });
  expect(res.ok(), await res.text()).toBe(true);
  const { user } = await (await peer.page.request.get("/api/me")).json();
  await peer.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(scriptLine(peer.page, "private action")).toBeVisible();
  return { ...peer, userId: user.id as string, email };
}

type RawSocket = { doc: Y.Doc; provider: HocuspocusProvider; synced: boolean; failure?: string; closed?: number; close(): void };
async function connectRaw(page: Page, name: string, generation: string | null): Promise<RawSocket> {
  const session = (await page.context().cookies()).find(c => c.name.includes("session"))!.value;
  const doc = new Y.Doc();
  const socket: RawSocket = {
    doc,
    synced: false,
    provider: new HocuspocusProvider({
      url: `ws://localhost:${process.env.E2E_PORT}/collab`,
      name,
      document: doc,
      WebSocketPolyfill: WebSocket,
      token: generation === null ? session : `${session}:${generation}`,
      onSynced: ({ state }) => { if (state) socket.synced = true; },
      onAuthenticationFailed: ({ reason }) => { socket.failure = reason; },
      onClose: ({ event }) => { socket.closed = event.code; },
    }),
    close() { socket.provider.destroy(); doc.destroy(); },
  };
  return socket;
}

async function waitForSync(socket: RawSocket) {
  await expect.poll(() => socket.synced || Boolean(socket.failure), { timeout: 15_000 }).toBe(true);
}

test("S5 S6 S17 focused undo in empty/populated fields, offline merge, and concurrent delete vs edit", async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, "Master");
  await expect(shotSummary(page)).toContainText("Saved");

  const editor = await addMember(page, browser, projectId, docId, "editor");
  try {
    await editor.page.getByRole("button", { name: "Shot list", exact: true }).click();
    await editor.page.getByRole("button", { name: "1-1 Master" }).click();

    const ownerNotes = page.getByRole("textbox", { name: "Notes", exact: true });
    const editorNotes = editor.page.getByRole("textbox", { name: "Notes", exact: true });

    // Round 1 & 2 undo fix: Ctrl+Z in an EMPTY Notes field must NOT delete the shot.
    await ownerNotes.click();
    await expect(ownerNotes).toHaveValue("");
    await page.keyboard.press("Control+z");
    await expect(page.getByRole("button", { name: "1-1 Master" })).toBeVisible();
    await expect(shotSummary(page)).toContainText("1 shot");

    // Local typing + remote peer insertion -> local Ctrl+Z removes only local text and preserves peer text.
    await ownerNotes.fill("Local");
    await expect(editorNotes).toHaveValue("Local");
    await editorNotes.click();
    await editorNotes.press("End");
    await editor.page.keyboard.type(" [peer]");
    await expect(ownerNotes).toHaveValue("Local [peer]");
    await ownerNotes.click();
    await page.keyboard.press("Control+z");
    await expect(ownerNotes).toHaveValue(" [peer]");
    await expect(editorNotes).toHaveValue(" [peer]");
    // Exhausted undo stack in Notes must still NOT leak into structural shot deletion.
    await page.keyboard.press("Control+z");
    await expect(ownerNotes).toHaveValue(" [peer]");
    await expect(page.getByRole("button", { name: "1-1 Master" })).toBeVisible();

    // Attach reference image, then test Ctrl+Z in EMPTY Image description and after typing.
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 24, g: 120, b: 190 } } }).png().toBuffer();
    await page.getByLabel("Add reference image").setInputFiles({ name: "ref.png", mimeType: "image/png", buffer: png });
    await expect(page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1, { timeout: 15_000 });
    const altField = page.getByRole("textbox", { name: "Image description", exact: true });
    await altField.click();
    await expect(altField).toHaveValue("");
    await page.keyboard.press("Control+z");
    await expect(page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1);
    await altField.fill("Blue frame");
    await page.keyboard.press("Control+z");
    await expect(altField).toHaveValue("");
    await expect(page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1);

    // Offline partition & reconnect merge (S5): independent fields + Notes text merge cleanly.
    await editor.ctx.setOffline(true);
    try {
      await page.getByRole("region", { name: "Shot inspector" }).getByRole("combobox", { name: "Size", exact: true }).selectOption("CU");
      await ownerNotes.click();
      await ownerNotes.press("Home");
      await page.keyboard.type("Online");

      await editor.page.getByRole("combobox", { name: "Angle", exact: true }).selectOption("overhead");
      await editorNotes.click();
      await editorNotes.press("End");
      await editor.page.keyboard.type(" Offline");
    } finally {
      await editor.ctx.setOffline(false);
    }

    await expect(ownerNotes).toHaveValue("Online [peer] Offline", { timeout: 25_000 });
    await expect(editorNotes).toHaveValue("Online [peer] Offline", { timeout: 25_000 });
    await expect(page.getByRole("combobox", { name: "Angle", exact: true })).toHaveValue("overhead");
    await expect(editor.page.getByRole("region", { name: "Shot inspector" }).getByRole("combobox", { name: "Size", exact: true })).toHaveValue("CU");

    await page.screenshot({ path: path.join(outDir, "qa-s3b-collab-inspector.png"), fullPage: false });

    // Concurrent delete vs offline edit (S6): offline field edit must NOT resurrect a deleted shot.
    await editor.ctx.setOffline(true);
    try {
      await page.getByRole("button", { name: "Delete shot", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Removed from script" })).toBeVisible();
      await expect(shotSummary(page)).toContainText("0 shots");

      const editorTitle = editor.page.getByRole("region", { name: "Shot inspector" }).getByLabel("Title");
      await editorTitle.fill("Offline edited title");
      await editorTitle.press("Tab");
    } finally {
      await editor.ctx.setOffline(false);
    }

    await expect(editor.page.getByRole("heading", { name: "Removed from script" })).toBeVisible({ timeout: 25_000 });
    await expect(shotSummary(page)).toContainText("0 shots");
    await expect(shotSummary(editor.page)).toContainText("0 shots");
  } finally {
    await editor.ctx.close();
  }
});

test("S13 S16 upload races: delete shot in-flight then restore+retry, and mid-session demotion to viewer", async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, "Race shot");
  await expect(shotSummary(page)).toContainText("Saved");

  const editor = await addMember(page, browser, projectId, docId, "editor");
  try {
    await editor.page.getByRole("button", { name: "Shot list", exact: true }).click();
    await editor.page.getByRole("button", { name: "1-1 Race shot" }).click();

    const png1 = await sharp({ create: { width: 12, height: 12, channels: 3, background: "green" } }).png().toBuffer();
    const png2 = await sharp({ create: { width: 12, height: 12, channels: 3, background: "orange" } }).png().toBuffer();

    // Race A: Hold POST /production-media while Owner deletes the shot, then release.
    let releaseFirst!: () => void;
    let hitFirst!: () => void;
    const firstReached = new Promise<void>(r => { hitFirst = r; });
    const firstGate = new Promise<void>(r => { releaseFirst = r; });
    let holdCount = 0;

    await editor.page.route("**/api/projects/*/production-media", async (route) => {
      if (route.request().method() === "POST" && holdCount === 0) {
        holdCount++;
        hitFirst();
        await firstGate;
      }
      await route.continue();
    });

    await editor.page.getByLabel("Add reference image").setInputFiles({ name: "race1.png", mimeType: "image/png", buffer: png1 });
    await firstReached;

    await page.getByRole("button", { name: "Delete shot", exact: true }).click();
    await expect(editor.page.getByRole("heading", { name: "Removed from script" })).toBeVisible({ timeout: 15_000 });
    releaseFirst();

    await expect(editor.page.getByText("Restore the shot before attaching the uploaded image.")).toBeVisible({ timeout: 15_000 });
    await expect(editor.page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(0);

    // Owner restores shot -> Editor clicks Retry -> attaches once cleanly.
    await page.getByRole("button", { name: "Restore shot", exact: true }).click();
    await expect(editor.page.getByRole("heading", { name: "Removed from script" })).toHaveCount(0, { timeout: 15_000 });
    await editor.page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(editor.page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1, { timeout: 15_000 });
    await expect(editor.page.getByText("race1.png")).toHaveCount(0);

    // Race B: Hold second upload while Owner demotes Editor to Viewer.
    await editor.page.unroute("**/api/projects/*/production-media");
    let releaseSecond!: () => void;
    let hitSecond!: () => void;
    const secondReached = new Promise<void>(r => { hitSecond = r; });
    const secondGate = new Promise<void>(r => { releaseSecond = r; });
    let secondHeld = false;

    await editor.page.route("**/api/projects/*/production-media", async (route) => {
      if (route.request().method() === "POST" && !secondHeld) {
        secondHeld = true;
        hitSecond();
        await secondGate;
      }
      await route.continue();
    });

    await editor.page.getByLabel("Add reference image").setInputFiles({ name: "race2.png", mimeType: "image/png", buffer: png2 });
    await secondReached;

    const demote = await page.request.patch(`/api/projects/${projectId}/members/${editor.userId}`, { data: { role: "viewer" } });
    expect(demote.ok(), await demote.text()).toBe(true);
    releaseSecond();

    // Demoted user cannot attach image; UI becomes read-only while Cancel upload remains available.
    await expect(editor.page.getByRole("button", { name: "Delete shot", exact: true })).toHaveCount(0, { timeout: 15_000 });
    await expect(editor.page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1);
    const cancelBtn = editor.page.getByRole("button", { name: "Cancel upload", exact: true });
    await expect(cancelBtn).toBeVisible({ timeout: 15_000 });
    await editor.page.screenshot({ path: path.join(outDir, "qa-s3b-upload-demotion.png"), fullPage: false });
    await cancelBtn.click();
    await expect(cancelBtn).toHaveCount(0);
    await expect(editor.page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1);
  } finally {
    await editor.ctx.close();
  }
});

test("S14 S22 S23 public share image reachability, restore generation tokens, /sync-replacements, and live WS sync guard", async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, "Hero shot");
  const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 220, g: 80, b: 40 } } }).png().toBuffer();
  await page.getByLabel("Add reference image").setInputFiles({ name: "hero.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".shot-reference[src^=\"/api/\"]")).toHaveCount(1, { timeout: 15_000 });
  await page.getByRole("textbox", { name: "Image description", exact: true }).fill("Hero frame");
  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/shot-list/csv`)).text()).toContain("Hero shot");

  // S14: Public share + live image decode + revocation stops media.
  const shareRes = await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: "shot-list", docId } });
  expect(shareRes.ok()).toBe(true);
  const { link } = await shareRes.json();

  const guest = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const shared = await guest.newPage();
    await shared.goto(link.url);
    await expect(shared.getByRole("heading", { name: /Hero shot/ })).toBeVisible();
    const img = shared.getByAltText("Hero frame");
    await expect(img).toBeVisible();
    await expect.poll(async () => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    await shared.screenshot({ path: path.join(outDir, "qa-s3b-public-share.png"), fullPage: false });

    const imgSrc = await img.getAttribute("src");
    expect(imgSrc).toContain(`/api/public/share/${link.token}/media/`);
    const pubJson = await (await shared.request.get(`/api/public/share/${link.token}`)).text();
    expect(pubJson).not.toContain("private action");
    expect(pubJson).not.toContain("lineId");
    expect(pubJson).not.toContain("/api/projects/");

    expect((await page.request.delete(`/api/projects/${projectId}/share-links/${link.token}`)).ok()).toBe(true);
    expect((await shared.request.get(imgSrc!)).status()).toBe(404);
    await shared.reload();
    await expect(shared.getByRole("heading", { name: "Link not available" })).toBeVisible();
  } finally {
    await guest.close();
  }

  // S22: In-place restore advances generation token, /sync-replacements authorization & malformed since, stale socket rejected.
  const viewer = await addMember(page, browser, projectId, docId, "viewer");
  const outsider = await newUserContext(browser, "Oscar Outsider", `qa-s3b-out-${randomUUID()}@example.com`);
  const editor = await addMember(page, browser, projectId, docId, "editor");
  try {
    const backup = await page.request.get(`/api/docs/${docId}/export/json`);
    expect(backup.ok()).toBe(true);
    const restore = await page.request.post(`/api/docs/${docId}/import?mode=restore`, {
      multipart: { file: { name: "Coverage.json", mimeType: "application/json", buffer: await backup.body() } },
    });
    expect(restore.ok(), await restore.text()).toBe(true);

    const ownerRep = await page.request.get(`/api/projects/${projectId}/sync-replacements?since=0`);
    expect(ownerRep.status()).toBe(200);
    const ownerBody = await ownerRep.json();
    expect(ownerBody.generation).not.toBe("0");
    expect(ownerBody.replacedDocs).toContain(docId);

    const viewerRep = await viewer.page.request.get(`/api/projects/${projectId}/sync-replacements?since=0`);
    expect(viewerRep.status()).toBe(200);
    expect(await viewerRep.json()).toEqual(ownerBody);

    expect((await outsider.page.request.get(`/api/projects/${projectId}/sync-replacements?since=0`)).status()).toBe(403);

    for (const badSince of ["abc", "-1", "0.5", "9999999999999999999999", "NaN", "__proto__"]) {
      const r = await page.request.get(`/api/projects/${projectId}/sync-replacements?since=${encodeURIComponent(badSince)}`);
      expect(r.status(), `since=${badSince}`).toBe(200);
      expect((await r.json()).replacedDocs, `since=${badSince}`).toBeNull();
    }

    // Stale generation ("0") and missing generation (null) must be rejected on WebSocket auth.
    const stale = await connectRaw(page, `project:${projectId}`, "0");
    const missing = await connectRaw(page, `project:${projectId}`, null);
    try {
      await waitForSync(stale);
      await waitForSync(missing);
      expect(stale.failure).toBe(`replacement:${ownerBody.generation}`);
      expect(missing.failure).toBe(`replacement:${ownerBody.generation}`);
    } finally {
      stale.close();
      missing.close();
    }

    // S23 live WebSocket check: Owner locks "private action" line in script; Editor raw socket sends same-update chain targeting locked line -> rejected.
    await page.getByRole("button", { name: "Go to script" }).click();
    await scriptLine(page, "private action").click();
    await page.keyboard.press("Control+Alt+l");
    await expect(page.locator(".pm-script:visible .el.locked")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByText("Saved & synced")).toBeVisible({ timeout: 10_000 });

    const scriptRes = await page.request.get(`/api/docs/${docId}/script`);
    expect(scriptRes.ok()).toBe(true);
    const sources = shotSources((await scriptRes.json()).script);
    const lockedId = [...sources.printable].find(([, l]) => l.text.includes("private action"))![0];
    const unlockedId = [...sources.printable].find(([, l]) => l.text.includes("car leaves"))![0];

    const editorSock = await connectRaw(editor.page, `project:${projectId}`, String(ownerBody.generation));
    try {
      await waitForSync(editorSock);
      expect(editorSock.synced).toBe(true);
      const rogueShotId = randomUUID();
      const rogueRefId = randomUUID();
      editorSock.doc.transact(() => {
        const refMap = editorSock.doc.getMap("shotRefFields");
        const k = JSON.stringify([docId, rogueRefId, "lineId", randomUUID()]);
        refMap.set(k, { v: unlockedId, t: [1, 1], w: "bob" });
        refMap.set(k, { v: lockedId, t: [1, 2], w: "bob" });
        const shotMap = editorSock.doc.getMap("shotFields");
        shotMap.set(JSON.stringify([docId, rogueShotId, "title", randomUUID()]), { v: "Rogue locked shot", t: [1, 3], w: "bob" });
      });
      await expect.poll(() => editorSock.closed, { timeout: 10_000 }).toBeDefined();
      expect([1000, 1008]).toContain(editorSock.closed);
    } finally {
      editorSock.close();
    }

    // Verify rogue shot was NOT persisted on the server.
    const csv = await (await page.request.get(`/api/docs/${docId}/shot-list/csv`)).text();
    expect(csv).not.toContain("Rogue locked shot");
  } finally {
    await viewer.ctx.close();
    await outsider.ctx.close();
    await editor.ctx.close();
  }
});
