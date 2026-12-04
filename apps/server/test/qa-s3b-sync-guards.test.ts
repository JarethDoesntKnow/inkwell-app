import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { installSharedModules } from "@inkwell/shared/modules";
import { replaceScriptInYdoc } from "@inkwell/shared/kernel";
import { parseFountain } from "@inkwell/shared/modules/transfer";
import {
  anchorShot,
  positionBetween,
  projectShots,
  shotSources,
  textRoot,
  writeFields,
} from "@inkwell/shared/modules/shot-list";
import { guard } from "../src/modules/shot-list/guard.js";
import { LineLocks } from "../src/lineLocks.js";
import { DocValidator, validateDocument } from "../src/docValidators.js";

installSharedModules();

const docId = "qa-s3b-script";
const foreignDocId = "qa-s3b-foreign-script";
const script = parseFountain("INT. STUDIO - DAY\n\nFree action line.\n\nLocked action line.\n\nThird free line.");
const source = shotSources(script);
const [, freeLine, lockedLine, thirdLine] = [...source.printable.keys()];
source.lines.get(lockedLine)!.lockedBy = "lock-holder";
const serverScript = new Y.Doc();
replaceScriptInYdoc(serverScript, script);

function makeGuard(knownAssets: string[] = []) {
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes("production_media")) {
          return knownAssets.includes(String(args[0])) ? { 1: 1 } : undefined;
        }
        return args[0] === docId ? { 1: 1 } : undefined;
      },
    }),
  };
  const readDoc = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(serverScript));
    return copy;
  };
  return guard({ db, readDoc } as never);
}

describe("S23: round 2 shot-list sync guard regressions", () => {
  test("same-update chains are rejected across all four guarded shot maps (gc on and off)", () => {
    const ownedAsset = crypto.randomUUID();
    const foreignAsset = crypto.randomUUID();
    const runGuard = makeGuard([ownedAsset]);

    for (const gc of [true, false]) {
      // 1. shotRefFields: free -> locked in one update
      {
        const client = new Y.Doc({ gc });
        const key = JSON.stringify([docId, crypto.randomUUID(), "lineId", crypto.randomUUID()]);
        client.transact(() => {
          const m = client.getMap("shotRefFields");
          m.set(key, { v: freeLine, t: [1, 0], w: "bob" });
          m.set(key, { v: lockedLine, t: [1, 1], w: "bob" });
        });
        const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
        expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
          .toThrow("A shot source line is locked.");
      }

      // 2. shotImageFields: owned asset -> foreign asset in one update
      {
        const client = new Y.Doc({ gc });
        const key = JSON.stringify([docId, crypto.randomUUID(), "assetId", crypto.randomUUID()]);
        client.transact(() => {
          const m = client.getMap("shotImageFields");
          m.set(key, { v: ownedAsset, t: [1, 0], w: "bob" });
          m.set(key, { v: foreignAsset, t: [1, 1], w: "bob" });
        });
        const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
        expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
          .toThrow("Image is unavailable in this project.");
      }

      // 3. shotFields: invalid -> valid on foreign/deleted docId in one update
      {
        const client = new Y.Doc({ gc });
        const key = JSON.stringify([foreignDocId, crypto.randomUUID(), "exists", crypto.randomUUID()]);
        client.transact(() => {
          const m = client.getMap("shotFields");
          m.set(key, { v: 12345, t: [1, 0], w: "bob" });
          m.set(key, { v: true, t: [1, 1], w: "bob" });
        });
        const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
        expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
          .toThrow("Shot source script is unavailable.");
      }

      // 4. productionReviews: invalid -> valid on foreign/deleted docId in one update
      {
        const client = new Y.Doc({ gc });
        const key = JSON.stringify([foreignDocId, crypto.randomUUID(), "complete", crypto.randomUUID()]);
        client.transact(() => {
          const m = client.getMap("productionReviews");
          m.set(key, { v: "not-a-bool", t: [1, 0], w: "bob" });
          m.set(key, { v: true, t: [1, 1], w: "bob" });
        });
        const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
        expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
          .toThrow("Shot source script is unavailable.");
      }
    }
  });

  test("nested Y.Map / Y.Text items with earlier same-update parents and origins cannot mask a forbidden overwrite", () => {
    const runGuard = makeGuard();
    const client = new Y.Doc({ gc: false });
    const key = JSON.stringify([docId, crypto.randomUUID(), "lineId", crypto.randomUUID()]);

    client.transact(() => {
      const m = client.getMap<unknown>("shotRefFields");
      // First write a nested Y.Map containing nested Y.Text & child map entries whose parent/origin are earlier in this update.
      const nestedMap = new Y.Map<unknown>();
      const nestedText = new Y.Text();
      nestedMap.set("text", nestedText);
      nestedMap.set("v", freeLine);
      nestedMap.set("v", lockedLine);
      m.set(key, nestedMap);
      nestedText.insert(0, "hello");
      nestedText.insert(5, " world");
      // Then overwrite the same register key with a valid envelope referencing the locked line.
      m.set(key, { v: lockedLine, t: [2, 0], w: "bob" });
    });

    const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
    expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
      .toThrow("A shot source line is locked.");
  });

  test("Y.Text roots (shotNotes, shotImageAlt, bdnote) with same-update origin chains pass cleanly while sibling forbidden writes fail", () => {
    const runGuard = makeGuard();
    const shotId = crypto.randomUUID();
    const imgId = crypto.randomUUID();

    // Valid Y.Text chains + valid shot write pass
    {
      const client = new Y.Doc({ gc: false });
      client.transact(() => {
        const notes = client.getText(textRoot("shotNotes", docId, shotId));
        notes.insert(0, "Part 1 ");
        notes.insert(7, "Part 2");
        const alt = client.getText(textRoot("shotImageAlt", docId, imgId));
        alt.insert(0, "Frame ");
        alt.insert(6, "alt");
        const bdnote = client.getText("bdnote:" + docId + "|scene1");
        bdnote.insert(0, "Breakdown ");
        bdnote.insert(10, "note");
        const key = JSON.stringify([docId, crypto.randomUUID(), "lineId", crypto.randomUUID()]);
        client.getMap("shotRefFields").set(key, { v: freeLine, t: [1, 0], w: "bob" });
      });
      const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
      expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
        .not.toThrow();
    }

    // Same Y.Text chains bundled with a forbidden locked-line chain still fail
    {
      const client = new Y.Doc({ gc: false });
      client.transact(() => {
        const notes = client.getText(textRoot("shotNotes", docId, shotId));
        notes.insert(0, "Benign ");
        notes.insert(7, "text");
        const key = JSON.stringify([docId, crypto.randomUUID(), "lineId", crypto.randomUUID()]);
        client.getMap("shotRefFields").set(key, { v: freeLine, t: [1, 0], w: "bob" });
        client.getMap("shotRefFields").set(key, { v: lockedLine, t: [1, 1], w: "bob" });
      });
      const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
      expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
        .toThrow("A shot source line is locked.");
    }
  });

  test("S7 + S23: prototype-name and separator IDs in same-update chains are still rejected", () => {
    const runGuard = makeGuard();
    const client = new Y.Doc({ gc: false });
    const weirdId = "__proto__:constructor|prototype/valueOf";
    const key = JSON.stringify([docId, weirdId, "lineId", "hasOwnProperty|op"]);
    client.transact(() => {
      const m = client.getMap("shotRefFields");
      m.set(key, { v: freeLine, t: [1, 0], w: "__proto__" });
      m.set(key, { v: lockedLine, t: [1, 1], w: "__proto__" });
    });
    const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
    expect(() => runGuard({ name: "project:p1", userId: "bob", document: new Y.Doc(), structs } as never))
      .toThrow("A shot source line is locked.");
  });
});

describe("Breakdown, LineLocks, and DocValidator guards with same-update chains and nested types", () => {
  test("LineLocks reverts same-update multi-step edits, deletions, and nested rogue elements on locked lines", () => {
    const server = new Y.Doc();
    replaceScriptInYdoc(server, script);
    const locks = new LineLocks(server);

    const bob = new Y.Doc({ gc: false });
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(server));
    bob.transact(() => {
      const root = bob.getXmlFragment("prosemirror");
      const nodes = root.toArray() as Y.XmlElement[];
      const target = nodes.find(n => n.getAttribute("id") === lockedLine)!;
      // Chain edits inside one transaction: change text twice, remove lockedBy, add rogue attribute, inject nested element.
      target.removeAttribute("lockedBy");
      target.setAttribute("lockedBy", "bob");
      target.setAttribute("type", "dialogue");
      target.setAttribute("__proto__", "polluted");
      const txt = target.toArray()[0] as Y.XmlText;
      txt.insert(0, "Tampered ");
      txt.insert(9, "twice ");
      const rogue = new Y.XmlElement("script");
      target.insert(target.length, [rogue]);
    });

    Y.applyUpdate(server, Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server)));
    locks.enforce("bob");

    const repaired = (server.getXmlFragment("prosemirror").toArray() as Y.XmlElement[])
      .find(n => n.getAttribute("id") === lockedLine)!;
    expect(repaired.getAttribute("lockedBy")).toBe("lock-holder");
    expect(repaired.getAttribute("type")).toBe("action");
    expect(repaired.toString()).toContain("Locked action line.");
    expect(repaired.toString()).not.toContain("Tampered");
    expect(repaired.toString()).not.toContain("<script");
  });

  test("DocValidator cleans nested Y.Map/Y.Text and __proto__ keys injected into Breakdown and shot maps while keeping text roots", () => {
    const project = new Y.Doc({ gc: false });
    const registry = {
      list: () => [
        { id: "breakdown.notes", kind: "project" as const, isTextRoot: (n: string) => n.startsWith("bdnote:") },
        { id: "shot-list.text", kind: "project" as const, isTextRoot: (n: string) => n.startsWith("shotNotes:") || n.startsWith("shotImageAlt:") },
      ],
    };
    project.transact(() => {
      const bd = project.getMap<unknown>("breakdown");
      const nested = new Y.Map<unknown>();
      nested.set("a", 1);
      nested.set("a", 2);
      bd.set("nested-entry", nested);
      bd.set("__proto__", { evil: true });
      bd.set("valid-scene", { manual: [], notes: "ok" });

      const elements = project.getMap<unknown>("elements");
      elements.set("nested-text", new Y.Text("bad"));
      elements.set("good-el", { name: "Prop", category: "props" });

      const shotFields = project.getMap<unknown>("shotFields");
      shotFields.set("bad-nested", new Y.Map());

      project.getText("bdnote:d1|s1").insert(0, "Scene breakdown note");
      project.getText(textRoot("shotNotes", docId, "s1")).insert(0, "Shot note");
    });

    validateDocument(project, "project", undefined, registry as never);

    expect(project.getMap("breakdown").has("nested-entry")).toBe(false);
    expect(project.getMap("breakdown").has("__proto__")).toBe(false);
    expect(project.getMap("breakdown").get("valid-scene")).toEqual({ manual: [], notes: "ok" });
    expect(project.getMap("elements").has("nested-text")).toBe(false);
    expect(project.getMap("elements").get("good-el")).toEqual({ name: "Prop", category: "props" });
    expect(project.getMap("shotFields").has("bad-nested")).toBe(false);
    expect(project.getText("bdnote:d1|s1").toString()).toBe("Scene breakdown note");
    expect(project.getText(textRoot("shotNotes", docId, "s1")).toString()).toBe("Shot note");
  });

  test("DocValidator on comments rejects same-update author spoofing and preserves other users messages", () => {
    const doc = new Y.Doc();
    const guardComments = new DocValidator(doc, "comments", { mayModerate: () => false });
    const alice = { id: "alice", name: "Alice" };
    const bob = { id: "bob", name: "Bob" };

    const t = new Y.Map<unknown>();
    t.set("id", "t1");
    t.set("resolved", false);
    const msgs = new Y.Array<unknown>();
    msgs.push([{ id: "m1", text: "Alice note", ts: 1 }]);
    t.set("messages", msgs);
    doc.getMap("threads").set("t1", t);
    guardComments.run(alice);

    // Bob attempts a same-transaction overwrite of thread author + deletion of Alice message
    doc.transact(() => {
      const thread = doc.getMap<Y.Map<unknown>>("threads").get("t1")!;
      thread.set("author", "alice");
      thread.set("author", "bob");
      thread.set("resolved", true);
      (thread.get("messages") as Y.Array<unknown>).delete(0, 1);
    });
    guardComments.run(bob);

    const repaired = doc.getMap<Y.Map<unknown>>("threads").get("t1")!;
    expect(repaired.get("author")).toBe("alice");
    expect(repaired.get("resolved")).toBe(false);
    expect((repaired.get("messages") as Y.Array<Record<string, unknown>>).toArray().map(m => m.text)).toEqual(["Alice note"]);
  });
});

describe("BUG REPRODUCTIONS (failing now): round 2 sync guard gaps", () => {
  test("BUG 1 (critical, S13/S23): non-lock-holder can hijack an existing shotRef on a locked line without writing field=lineId", () => {
    const runGuard = makeGuard();
    const server = new Y.Doc();
    // Lock holder creates a shot covering her locked line.
    const aliceShotId = anchorShot(server, docId, source, [lockedLine], () => false, { title: "Alice locked shot" });
    const before = projectShots(server, docId, source);
    const aliceShot = before.shots.find(s => s.id === aliceShotId)!;
    const lockedRefId = aliceShot.refs[0].id;

    // Another editor clones server state, creates a new shot, and reassigns Alice shotRef (shotId + generation)
    // to Bob new shot without ever writing field === "lineId".
    const bob = new Y.Doc();
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(server));
    const bobShotId = crypto.randomUUID();
    const bobGen = crypto.randomUUID();
    writeFields(bob, docId, [
      ["shotFields", bobShotId, "exists", true],
      ["shotFields", bobShotId, "title", "Bob hijacked locked line"],
      ["shotFields", bobShotId, "sourceSceneId", aliceShot.sceneId],
      ["shotFields", bobShotId, "anchorGeneration", bobGen],
      ["shotFields", bobShotId, "position", positionBetween(aliceShot.position, null)],
      ["shotRefFields", lockedRefId, "shotId", bobShotId],
      ["shotRefFields", lockedRefId, "generation", bobGen],
    ]);
    const update = Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server));
    const structs = Y.decodeUpdate(update).structs;

    // Expected: guard must refuse attaching or modifying a shotRef whose lineId is locked by another writer.
    expect(() => runGuard({ name: "project:p1", userId: "bob", document: server, structs } as never))
      .toThrow("A shot source line is locked.");
  });

  test("BUG 1b (critical, S13/S23): non-lock-holder can revert shotFields.anchorGeneration to an older generation covering a now-locked line", () => {
    const runGuard = makeGuard();
    const server = new Y.Doc();
    // Initially shot covered lockedLine (gen1), then lock-holder relinked it to thirdLine (gen2).
    const shotId = anchorShot(server, docId, source, [lockedLine], () => false, { title: "Moved shot" });
    const gen1 = projectShots(server, docId, source).shots[0].generation;
    anchorShot(server, docId, source, [thirdLine], () => false, { shotId });
    expect(projectShots(server, docId, source).shots[0].refs.map(r => r.lineId)).toEqual([thirdLine]);

    // Bob writes anchorGeneration = gen1 without writing any shotRefFields.lineId!
    const bob = new Y.Doc();
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(server));
    writeFields(bob, docId, [["shotFields", shotId, "anchorGeneration", gen1]]);
    const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))).structs;

    // Expected: guard must refuse relinking back onto a generation containing another writer locked line.
    expect(() => runGuard({ name: "project:p1", userId: "bob", document: server, structs } as never))
      .toThrow("A shot source line is locked.");
  });

  test("BUG 2 (major, S23): GC origin + missing cross-client rightOrigin bypasses missingCrossClient and poisons pendingStructs for other editors", () => {
    const runGuard = makeGuard();
    const alice = new Y.Doc({ gc: true });
    alice.clientID = 100;
    const nested = new Y.Map<unknown>();
    nested.set("x", 1);
    alice.getMap("breakdown").set("k", nested);
    alice.getMap("breakdown").delete("k");

    const server = new Y.Doc({ gc: true });
    Y.applyUpdate(server, Y.encodeStateAsUpdate(alice));
    const gcStruct = server.store.clients.get(100)!.find(s => s instanceof Y.GC)!;
    const nextAliceClock = Y.getState(server.store, 100);

    // Bob crafts an incomplete cross-client item referencing an existing Y.GC as origin
    // and Alice future clock as rightOrigin, carrying a forbidden locked line.
    const poisoned = new Y.Item(
      Y.createID(200, 0),
      null,
      gcStruct.id,
      null,
      Y.createID(100, nextAliceClock),
      null,
      null,
      new Y.ContentAny([{ v: lockedLine, t: [9_999_999_999, 0], w: "bob" }]),
    );
    const tmp = new Y.Doc();
    tmp.store.clients.set(200, [poisoned]);
    const bobUpdate = Y.encodeStateAsUpdate(tmp);
    const owners = new Map([[100, { id: "lock-holder" }], [200, { id: "bob" }]]);

    // Expected: incomplete cross-client update must be rejected immediately so it cannot poison pendingStructs.
    expect(() => runGuard({
      name: "project:p1",
      userId: "bob",
      document: server,
      structs: Y.decodeUpdate(bobUpdate).structs,
      owners,
    } as never)).toThrow("Incomplete collaborative update.");
  });
});
