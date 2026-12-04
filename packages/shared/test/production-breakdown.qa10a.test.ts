import { test, expect } from "vitest";
import * as Y from "yjs";
import { addManualItem, setSceneNotes, setSceneSnapshot, readSceneRecords, collectProduction, restoreProduction, replaceProduction } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
const doc = () => parseFountain("INT. LIVE - DAY\n\nQuiet.\n");
test("QA10a portable round trip keeps distinct deleted sheets with identical contents", () => {
  const p = new Y.Doc(),
    q = new Y.Doc(),
    s = doc();
  for (const id of ["lost-a", "lost-b"]) {
    setSceneNotes(p, "d", id, "Same continuity");
    addManualItem(p, "d", id, { category: "props", name: "Lamp" });
    setSceneSnapshot(p, "d", id, {
      number: id === "lost-a" ? "1" : "2",
      heading: id === "lost-a" ? "INT. FIRST - DAY" : "EXT. SECOND - DAY",
      hash: "same-body",
    });
  }
  const portable = collectProduction(p, "d", s)!;
  expect(portable.removed).toHaveLength(2);
  restoreProduction(q, "copy", s, portable);
  expect(Object.values(readSceneRecords(q, "copy"))).toHaveLength(2);
});
test("QA10a backup restore restores edited deleted-sheet notes without duplicating its sheet", () => {
  const p = new Y.Doc(),
    s = doc();
  setSceneNotes(p, "d", "lost", "SAVED");
  setSceneSnapshot(p, "d", "lost", {
    number: "3",
    heading: "INT. LOST - DAY",
    hash: "body",
  });
  const saved = collectProduction(p, "d", s)!;
  setSceneNotes(p, "d", "lost", "CHANGED");
  replaceProduction(p, "d", s, saved);
  const records = Object.values(readSceneRecords(p, "d"));
  expect(records).toHaveLength(1);
  expect(records[0].notes).toBe("SAVED");
});
import fc from "fast-check";
test("QA10a property deleted-sheet identity survives even when contents coincide", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 2, max: 12 }),
      fc.stringMatching(/^[a-z]{1,12}$/),
      (count, notes) => {
        const p = new Y.Doc(),
          q = new Y.Doc(),
          s = doc();
        for (let i = 0; i < count; i++) {
          setSceneNotes(p, "d", `lost-${i}`, notes);
          setSceneSnapshot(p, "d", `lost-${i}`, {
            number: String(i),
            heading: `INT. ROOM ${i} - DAY`,
            hash: "equal-body",
          });
        }
        restoreProduction(q, "new", s, collectProduction(p, "d", s));
        expect(Object.keys(readSceneRecords(q, "new"))).toHaveLength(count);
      },
    ),
    { numRuns: 100 },
  );
});
