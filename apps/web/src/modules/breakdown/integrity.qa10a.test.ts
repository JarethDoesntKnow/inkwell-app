import { test, expect } from "vitest";
import * as Y from "yjs";
import { addManualItem, patchElement, readElementRecords, readSceneRecords } from '@inkwell/shared/modules/breakdown';
import { replaceScriptInYdoc, readMeta } from '@inkwell/shared/kernel';
import { renameElement } from "./rename";
import { breakdownHistory, breakdownEdit } from "./history";
function setup() {
  const p = new Y.Doc(),
    s = new Y.Doc();
  replaceScriptInYdoc(s, {
    meta: {
      template: "feature",
      tags: [
        {
          id: "t",
          name: "Alpha",
          category: "props",
          element: true,
          color: "#fff",
        },
      ],
    },
    blocks: [
      {
        kind: "line",
        id: "scene",
        type: "scene",
        runs: [{ text: "INT. ROOM - DAY" }],
      },
      {
        kind: "line",
        id: "action",
        type: "action",
        runs: [{ text: "Alpha", tags: ["t"] }],
      },
    ],
  } as any);
  patchElement(
    p,
    "props:alpha",
    { name: "Alpha", category: "props" },
    { notes: "ORIGINAL", source: "Supplier" },
  );
  addManualItem(p, "d", "scene", { name: "Alpha", category: "props" });
  return { p, s };
}
test("QA10a recreating an intermediate former name keeps ancestor fields on the renamed element", () => {
  const { p, s } = setup();
  renameElement(p, [s], "props:alpha", "Bravo");
  renameElement(p, [s], "props:bravo", "Charlie");
  addManualItem(p, "d", "new", { name: "Bravo", category: "props" });
  expect(readElementRecords(p)["props:charlie"]).toMatchObject({
    notes: "ORIGINAL",
    source: "Supplier",
  });
  expect(readElementRecords(p)["props:bravo"]?.notes).toBeUndefined();
});
test("QA10a rename undo restores capitalization-only change", () => {
  const { p, s } = setup();
  breakdownEdit(p, () => renameElement(p, [s], "props:alpha", "ALPHA"));
  breakdownHistory(p).undo();
  expect(readMeta(s).tags?.[0].name).toBe("Alpha");
  expect(readSceneRecords(p, "d").scene.items[0].name).toBe("Alpha");
});
test("QA10a rename refuses a name used only as a manual sheet element", () => {
  const { p, s } = setup();
  addManualItem(p, "other", "scene", { name: "Bravo", category: "props" });
  expect(renameElement(p, [s], "props:alpha", "Bravo")).not.toBeNull();
});
test("QA10a undo rename after another person reuses old name preserves both entities", () => {
  const { p, s } = setup();
  breakdownEdit(p, () => renameElement(p, [s], "props:alpha", "Bravo"));
  // builder: address the new element by its returned identity; the original key remains the original id.
  const reusedId = addManualItem(p, "other", "scene", { name: "Alpha", category: "props" })!;
  patchElement(
    p,
    reusedId,
    { name: "Alpha", category: "props" },
    { notes: "NEW ENTITY" },
  );
  breakdownHistory(p).undo();
  expect(readElementRecords(p)["props:bravo"]).toMatchObject({
    notes: "ORIGINAL",
  });
  expect(readElementRecords(p)["props:alpha"]).toMatchObject({
    notes: "NEW ENTITY",
  });
});
import { restoreProduction } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
test("QA10a importing an old name preserves existing renamed element fields", () => {
  const { p, s } = setup();
  renameElement(p, [s], "props:alpha", "Bravo");
  restoreProduction(p, "imported", parseFountain("INT. ROOM - DAY\n\nQuiet."), {
    version: 1,
    scenes: [],
    elements: {
      "props:alpha": {
        name: "Alpha",
        category: "props",
        notes: "IMPORTED",
        source: "Different supplier",
      },
    },
  });
  expect(readElementRecords(p)["props:bravo"]).toMatchObject({
    notes: "ORIGINAL",
    source: "Supplier",
  });
});
test("QA10a recreating intermediate name does not redirect earlier aliases to the new element", () => {
  const { p, s } = setup();
  renameElement(p, [s], "props:alpha", "Bravo");
  renameElement(p, [s], "props:bravo", "Charlie");
  addManualItem(p, "other", "scene", { name: "Bravo", category: "props" });
  patchElement(
    p,
    "props:bravo",
    { name: "Bravo", category: "props" },
    { notes: "NEW BRAVO" },
  );
  patchElement(
    p,
    "props:alpha",
    { name: "Alpha", category: "props" },
    { source: "LATE ORIGINAL UPDATE" },
  );
  expect(readElementRecords(p)["props:charlie"].source).toBe(
    "LATE ORIGINAL UPDATE",
  );
  expect(readElementRecords(p)["props:bravo"]).toMatchObject({
    notes: "NEW BRAVO",
  });
  expect(readElementRecords(p)["props:bravo"].source).toBeUndefined();
});
