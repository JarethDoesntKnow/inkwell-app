import { test, expect } from "@playwright/test";
import { asAdmin } from "./helpers";
async function fixture(page: any, production: any) {
  await asAdmin(page);
  const { project } = await (
    await page.request.post("/api/projects", {
      data: { name: `QA10a ${Date.now()}` },
    })
  ).json();
  const raw = {
    meta: { template: "feature", production },
    blocks: [
      {
        kind: "line",
        id: "live",
        type: "scene",
        runs: [{ text: "INT. LIVE - DAY" }],
      },
      {
        kind: "line",
        id: "action",
        type: "action",
        runs: [{ text: "Alpha", tags: ["tag"] }],
      },
    ],
  };
  (raw.meta as any).tags = [
    {
      id: "tag",
      name: "Alpha",
      category: "props",
      element: true,
      color: "#fff",
    },
  ];
  const r = await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: {
      file: {
        name: "QA10a.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(raw)),
      },
    },
  });
  expect(r.ok()).toBe(true);
  const { document } = await r.json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator(".pm-script:visible")).toBeVisible();
  return { project, document };
}
test("QA10a import keeps both distinct deleted scenes with equal continuity", async ({
  page,
}, info) => {
  const { document } = await fixture(page, {
    version: 1,
    scenes: [],
    removed: [
      {
        notes: "Shared continuity",
        items: [{ category: "props", name: "Lamp" }],
        snapshot: { number: "1", heading: "INT. FIRST - DAY", hash: "same" },
      },
      {
        notes: "Shared continuity",
        items: [{ category: "props", name: "Lamp" }],
        snapshot: { number: "2", heading: "EXT. SECOND - NIGHT", hash: "same" },
      },
    ],
  });
  await page.keyboard.press("Control+Alt+k");
  await expect(page.getByRole("navigation", { name: "Scenes" })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("collapsed-deleted-sheets.png"),
    fullPage: true,
  });
  const exported = await (
    await page.request.get(`/api/docs/${document.id}/export/json`)
  ).json();
  expect(exported.document.meta.production.removed).toHaveLength(2);
});
test("QA10a capitalization rename undo restores script tag spelling", async ({
  page,
}, info) => {
  const { document } = await fixture(page, {
    version: 1,
    scenes: [],
    elements: {
      "props:alpha": { name: "Alpha", category: "props", notes: "Original" },
    },
  });
  await page.keyboard.press("Control+Alt+k");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByLabel("Element name", { exact: true }).fill("ALPHA");
  await page.getByLabel("Element name", { exact: true }).blur();
  await expect
    .poll(async () => {
      const x = await (
        await page.request.get(`/api/docs/${document.id}/script`)
      ).json();
      return x.script.meta.tags[0].name;
    })
    .toBe("ALPHA");
  await page.keyboard.press("Control+p");
  await page.getByPlaceholder("Type a command…").fill("Undo");
  await page.keyboard.press("Enter");
  await page.screenshot({
    path: info.outputPath("case-rename-undo.png"),
    fullPage: true,
  });
  await expect
    .poll(async () => {
      const x = await (
        await page.request.get(`/api/docs/${document.id}/script`)
      ).json();
      return x.script.meta.tags[0].name;
    })
    .toBe("Alpha");
});
test("QA10a rename refuses collision with imported manual-only element", async ({
  page,
}, info) => {
  await fixture(page, {
    version: 1,
    scenes: [{ scene: 0, items: [{ category: "props", name: "Bravo" }] }],
    elements: { "props:alpha": { name: "Alpha", category: "props" } },
  });
  await page.keyboard.press("Control+Alt+k");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByLabel("Element name", { exact: true }).fill("Bravo");
  await page.getByLabel("Element name", { exact: true }).blur();
  await page.screenshot({
    path: info.outputPath("manual-name-collision.png"),
    fullPage: true,
  });
  await expect(page.locator(".entity-page:visible")).toContainText(
    "already exists",
  );
});
test("QA10a invalid parents never create imports documents or moves", async ({
  page,
}) => {
  const { project, document } = await fixture(page, { version: 1, scenes: [] });
  const other = await (
    await page.request.post("/api/projects", { data: { name: "Other QA10a" } })
  ).json();
  const folder = await (
    await page.request.post(`/api/projects/${other.project.id}/docs`, {
      data: { name: "Foreign folder", kind: "folder" },
    })
  ).json();
  for (const parentId of ["missing", document.id, folder.document.id]) {
    const r = await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: {
        parentId,
        file: {
          name: "invalid-parent.json",
          mimeType: "application/json",
          buffer: Buffer.from("{}"),
        },
      },
    });
    expect(r.status()).toBeGreaterThanOrEqual(400);
    expect(r.status()).toBeLessThan(500);
    expect((await r.json()).error).toContain("invalid-parent.json");
    for (const result of [
      await page.request.post(`/api/projects/${project.id}/docs`, {
        data: { name: "Invalid child", kind: "script", parentId },
      }),
      await page.request.patch(`/api/docs/${document.id}`, {
        data: { parentId },
      }),
    ]) {
      expect(result.status()).toBeGreaterThanOrEqual(400);
      expect(result.status()).toBeLessThan(500);
    }
  }
});
test("QA10a importing former name never overwrites renamed project fields", async ({
  page,
}, info) => {
  const { project, document } = await fixture(page, {
    version: 1,
    scenes: [],
    elements: {
      "props:alpha": {
        name: "Alpha",
        category: "props",
        notes: "Original continuity",
      },
    },
  });
  await page.keyboard.press("Control+Alt+k");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await page.getByLabel("Element name", { exact: true }).fill("Bravo");
  await page.getByLabel("Element name", { exact: true }).blur();
  await expect(page.getByLabel("Element name", { exact: true })).toHaveValue(
    "Bravo",
  );
  const imported = {
    meta: {
      template: "feature",
      production: {
        version: 1,
        scenes: [],
        elements: {
          "props:alpha": {
            name: "Alpha",
            category: "props",
            notes: "IMPORTED REPLACEMENT",
          },
        },
      },
    },
    blocks: [
      {
        kind: "line",
        id: "s",
        type: "scene",
        runs: [{ text: "INT. IMPORTED - DAY" }],
      },
    ],
  };
  const r = await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: {
      file: {
        name: "old-name.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(imported)),
      },
    },
  });
  expect(r.ok()).toBe(true);
  await page.screenshot({
    path: info.outputPath("overwritten-existing-record.png"),
    fullPage: true,
  });
  const exported = await (
    await page.request.get(`/api/docs/${document.id}/export/json`)
  ).json();
  expect(exported.document.meta.production.elements["props:bravo"].notes).toBe(
    "Original continuity",
  );
});
