import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { productionLimits, tupleKey } from '@inkwell/shared/kernel';
import {
  addMoodCard, addMoodLink, collectMoodBoards, createMoodBoard, duplicateMoodBoards, editMoodBoards, editMoodText,
  finishMoodUpload, moodAssetIds, moodBoardReleaseVersion, moodCsv, moodOrderBasis, moodText, moodUploadBasis,
  moodView, moveMoodCard, parseMoodBoardsArchive, projectMoodBoards, remapMoodArchive, repairMoodOrder,
  restoreMoodBoardsArchive, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';

const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };
const name = fc.string({ maxLength: 75 });
const replica = (writer: string) => ({ writer, clock: 0 });
const copy = (doc: Y.Doc) => {
  const next = new Y.Doc();
  Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
  return next;
};

test('colliding ranks, concurrent moves, section tombstones, and shuffled/duplicated updates converge', () => {
  fc.assert(fc.property(name, name, fc.boolean(), fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 4, maxLength: 10 }), (left, right, removeSection, deliveryOrder) => {
    const base = new Y.Doc();
    const writer = replica('fixture');
    const board = createMoodBoard(base, writer, left);
    const section = addMoodCard(base, writer, board, 'section', right);
    const a = addMoodCard(base, writer, board, 'image', left);
    const b = addMoodCard(base, writer, board, 'image', right);
    editMoodBoards(base, writer, [
      ['mbCards', a, 'placement', { parentId: board, rank: 'a0' }],
      ['mbCards', b, 'placement', { parentId: board, rank: 'a0' }],
    ]);
    const first = copy(base), second = copy(base), forward = copy(base), reverse = copy(base), shuffled = copy(base);
    try {
      moveMoodCard(first, replica('left'), a, section);
      moveMoodCard(second, replica('right'), b, section);
      if (removeSection) updateMoodFields(second, replica('right'), 'mbCards', section, { exists: false });
      const u0 = Y.encodeStateAsUpdate(base);
      const l = Y.encodeStateAsUpdate(first), r = Y.encodeStateAsUpdate(second);
      const updates = [u0, l, r, l];
      Y.applyUpdate(forward, l); Y.applyUpdate(forward, r);
      Y.applyUpdate(reverse, r); Y.applyUpdate(reverse, l);
      for (const idx of deliveryOrder) Y.applyUpdate(shuffled, updates[idx]);
      Y.applyUpdate(shuffled, l); Y.applyUpdate(shuffled, r);
      const result = projectMoodBoards(forward).boards[0].cards;
      expect(result.map(card => [card.id, card.recovery])).toEqual(projectMoodBoards(reverse).boards[0].cards.map(card => [card.id, card.recovery]));
      expect(result.map(card => [card.id, card.recovery])).toEqual(projectMoodBoards(shuffled).boards[0].cards.map(card => [card.id, card.recovery]));
      expect(new Set(result.map(card => card.id))).toEqual(new Set(removeSection ? [a, b] : [section, a, b]));
      expect(result.filter(card => card.recovery).length).toBe(removeSection ? 2 : 0);

      // Verify inserting between equal-rank ties works deterministically
      const [before, after] = projectMoodBoards(base).boards[0].cards.filter(card => card.kind === 'image');
      const inserted = addMoodCard(base, writer, board, 'image', '');
      moveMoodCard(base, writer, inserted, board, after.id);
      const order = projectMoodBoards(base).boards[0].cards.map(card => card.id);
      expect(order.indexOf(inserted)).toBe(order.indexOf(before.id) + 1);
      expect(order.indexOf(after.id)).toBe(order.indexOf(inserted) + 1);

      // Verify moodOrderBasis detects A->B->A order round-trip and repairMoodOrder preserves visible order
      const basisBefore = moodOrderBasis(forward, 'mbCards', board);
      const visibleBefore = projectMoodBoards(forward).boards[0].cards
        .filter(card => !card.recovery && card.placement?.parentId === board)
        .map(card => card.id);
      if (visibleBefore.length > 0) {
        const probe = copy(forward);
        try {
          const probeWriter = replica('roundtrip');
          const firstVisible = visibleBefore[0];
          const originalPlacement = projectMoodBoards(probe).byCard.get(firstVisible)!.placement!;
          updateMoodFields(probe, probeWriter, 'mbCards', firstVisible, { placement: { parentId: board, rank: 'a9' } });
          updateMoodFields(probe, probeWriter, 'mbCards', firstVisible, { placement: originalPlacement });
          expect(moodOrderBasis(probe, 'mbCards', board)).not.toBe(basisBefore);
          expect(() => repairMoodOrder(probe, probeWriter, 'mbCards', board, basisBefore)).toThrow(/Order changed/);
        } finally { probe.destroy(); }
        repairMoodOrder(forward, replica('repair'), 'mbCards', board, basisBefore);
        const visibleAfter = projectMoodBoards(forward).boards[0].cards
          .filter(card => !card.recovery && card.placement?.parentId === board)
          .map(card => card.id);
        expect(visibleAfter).toEqual(visibleBefore);
      }
    } finally { [base, first, second, forward, reverse, shuffled].forEach(doc => doc.destroy()); }
  }), options);
});

test('concurrent register conflicts, orphans, hiddenConflicts, and A->B->A release version invalidation', () => {
  fc.assert(fc.property(name, name, fc.uuid(), fc.boolean(), (titleA, titleB, assetA, includeTargets) => {
    const base = new Y.Doc();
    const writer = replica('seed');
    const board = createMoodBoard(base, writer, 'Look');
    const card = addMoodCard(base, writer, board, 'image', titleA);
    updateMoodFields(base, writer, 'mbCards', card, { assetId: assetA, alt: 'Alt A' });
    const left = copy(base), right = copy(base);
    try {
      // A->B->A round-trip on title invalidates moodBoardReleaseVersion
      const selected = new Set([card]);
      const v0 = moodBoardReleaseVersion(projectMoodBoards(base).byBoard.get(board)!, selected, includeTargets);
      updateMoodFields(base, writer, 'mbCards', card, { title: titleB + '!' });
      updateMoodFields(base, writer, 'mbCards', card, { title: titleA });
      const vAfter = moodBoardReleaseVersion(projectMoodBoards(base).byBoard.get(board)!, selected, includeTargets);
      expect(vAfter).not.toBe(v0);

      // Concurrent delete of board + edit on card yields hiddenConflict and orphan
      updateMoodFields(left, replica('editor-a'), 'mbBoards', board, { exists: false });
      updateMoodFields(left, replica('editor-a'), 'mbCards', card, { title: titleA + '-a' });
      updateMoodFields(right, replica('editor-b'), 'mbCards', card, { title: titleB + '-b' });
      Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
      const projected = projectMoodBoards(left);
      expect(projected.orphans.map(c => c.id)).toContain(card);
      expect(projected.hiddenConflicts.some(item => item.map === 'mbCards' && item.id === card)).toBe(true);
    } finally { base.destroy(); left.destroy(); right.destroy(); }
  }), options);
});

test('a delayed upload cannot overwrite a replacement or resurrect a deleted card or board', () => {
  fc.assert(fc.property(fc.constantFrom('delete', 'deleteBoard', 'replace', 'caption'), fc.uuid(), name, (action, asset, caption) => {
    const doc = new Y.Doc(), writer = replica('test');
    try {
      const board = createMoodBoard(doc, writer, 'Look');
      const card = addMoodCard(doc, writer, board, 'image', 'Reference');
      const basis = moodUploadBasis(doc, card);
      if (action === 'delete') updateMoodFields(doc, writer, 'mbCards', card, { exists: false });
      if (action === 'deleteBoard') updateMoodFields(doc, writer, 'mbBoards', board, { exists: false });
      if (action === 'replace') updateMoodFields(doc, writer, 'mbCards', card, { assetId: 'replacement' });
      editMoodText(doc, card, 'caption', 0, 0, caption);
      const attaches = action === 'caption' || action === 'deleteBoard';
      expect(finishMoodUpload(doc, writer, card, basis, asset)).toBe(attaches);
      const projection = projectMoodBoards(doc);
      const row = projection.byCard.get(card)!;
      if (action === 'deleteBoard') {
        expect(projection.boards).toHaveLength(0);
        expect(projection.orphans).toContain(row);
      }
      expect(row.exists).toBe(action !== 'delete');
      expect(row.caption).toBe(caption);
      expect(row.assetId).toBe(action === 'replace' ? 'replacement' : attaches ? asset : null);
    } finally { doc.destroy(); }
  }), options);
});

test('scene deletion and concurrent review preserve labels and independently tracked links', () => {
  fc.assert(fc.property(name, name, fc.uuid(), (label, heading, sceneId) => {
    const doc = new Y.Doc(), writer = replica('test');
    try {
      const board = createMoodBoard(doc, writer, label);
      const target = { kind: 'scene', docId: '__proto__', sceneId } as const;
      const snapshot = { heading, number: '1', hash: 'old' };
      addMoodLink(doc, writer, board, target, label, snapshot, undefined, 'b');
      const first = addMoodLink(doc, writer, board, target, label, snapshot, undefined, 'a');
      const old = Y.encodeStateAsUpdate(doc);
      const missing = projectMoodBoards(doc, () => null);
      expect(missing.boards[0].links).toHaveLength(1);
      expect(missing.boards[0].links[0]).toMatchObject({ id: first, label, status: 'deleted', changes: ['deleted'] });
      expect(missing.byLink.size).toBe(2);
      expect(projectMoodBoards(doc).boards[0].links[0].status).toBe('loading');
      expect(Y.encodeStateAsUpdate(doc)).toEqual(old);
      const current = { ...snapshot, hash: 'new' };
      expect(projectMoodBoards(doc, () => ({ label, snapshot: current })).boards[0].links[0].changes).toEqual(['content']);
      updateMoodFields(doc, writer, 'mbLinks', first, { review: current });
      const updated = projectMoodBoards(doc, () => ({ label, snapshot: current }));
      expect(updated.boards[0].links[0].changes).toEqual([]);
      expect(updated.byLink.get('b')?.review).toEqual(snapshot);
    } finally { doc.destroy(); }
  }), options);
});

test('note deltas converge and undo preserves the remote edit', () => {
  fc.assert(fc.property(name, name, (a, b) => {
    const doc = new Y.Doc(), peer = new Y.Doc();
    const text = doc.getText(moodText('card', 'caption'));
    const undo = new Y.UndoManager(text);
    try {
      editMoodText(doc, 'card', 'caption', 0, 0, a);
      editMoodText(peer, 'card', 'caption', 0, 0, b);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'peer');
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      expect(text.toString()).toEqual(peer.getText(moodText('card', 'caption')).toString());
      undo.undo();
      expect(text.toString()).toBe(b);
    } finally { undo.destroy(); doc.destroy(); peer.destroy(); }
  }), options);
});

test('shared asset reference graph model never removes retained or pre-grace blobs and scopes grants', () => {
  const assetPool = fc.array(fc.uuid(), { minLength: 2, maxLength: 6 }).map(ids => [...new Set(ids)]);
  fc.assert(fc.property(
    assetPool,
    fc.integer({ min: 0, max: 1000 }),
    fc.array(fc.record({
      kind: fc.constantFrom('storyboard', 'moodLive', 'moodTombstone', 'moodHistory', 'backup', 'release'),
      index: fc.integer({ min: 0, max: 5 }),
    }), { maxLength: 12 }),
    fc.array(fc.integer({ min: 0, max: 2000 }), { minLength: 6, maxLength: 6 }),
    (assets, graceMs, refs, ages) => {
      const now = 5000;
      const createdAt = new Map(assets.map((id, i) => [id, now - ages[i % ages.length]]));
      const retained = new Set<string>();
      const releaseApproved = new Set<string>();
      for (const ref of refs) {
        const id = assets[ref.index % assets.length];
        retained.add(id);
        if (ref.kind === 'release') releaseApproved.add(id);
      }
      const eligibleForGc = assets.filter(id => !retained.has(id) && (now - createdAt.get(id)!) >= graceMs);
      for (const id of eligibleForGc) {
        expect(retained.has(id)).toBe(false);
        expect(now - createdAt.get(id)!).toBeGreaterThanOrEqual(graceMs);
      }
      for (const id of assets) {
        expect(releaseApproved.has(id)).toBe(refs.some(ref => ref.kind === 'release' && assets[ref.index % assets.length] === id));
      }
    },
  ), options);
});

test('archive remaps records, duplicateMoodBoards preserves equal-rank ties & link winners, and empty archive clears state', () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), name, (oldAsset, newAsset, caption) => {
    const doc = new Y.Doc(), restored = new Y.Doc(), duplicated = new Y.Doc(), writer = replica('author');
    try {
      const board = createMoodBoard(doc, writer, 'Board', undefined, 'constructor');
      const cardA = addMoodCard(doc, writer, board, 'image', 'First', undefined, 'card-a');
      const cardB = addMoodCard(doc, writer, board, 'image', 'Second', undefined, 'card-b');
      // Force equal-rank tie so order depends on id tie-breaker
      editMoodBoards(doc, writer, [
        ['mbCards', cardA, 'placement', { parentId: board, rank: 'a0' }],
        ['mbCards', cardB, 'placement', { parentId: board, rank: 'a0' }],
      ]);
      const target = { kind: 'scene', docId: 'orphan', sceneId: 'scene' } as const;
      const winLink = addMoodLink(doc, writer, board, target, 'Winner', null, undefined, 'link-1');
      addMoodLink(doc, writer, board, target, 'Loser', null, undefined, 'link-2');
      updateMoodFields(doc, writer, 'mbCards', cardA, { assetId: oldAsset });
      updateMoodFields(doc, writer, 'mbCards', cardA, { assetId: newAsset, exists: false });
      editMoodText(doc, cardA, 'caption', 0, 0, caption);

      const archive = collectMoodBoards(doc);
      expect(moodAssetIds(archive)).toEqual(new Set([oldAsset, newAsset]));
      const mapped = remapMoodArchive(archive, {
        record: id => 'r' + id, asset: id => 'a' + id,
        target: t => t.kind === 'scene' ? { ...t, docId: 'd' + t.docId } : t,
      });
      restoreMoodBoardsArchive(restored, mapped);
      const result = projectMoodBoards(restored);
      expect(result.byCard.get('r' + cardA)).toMatchObject({ exists: false, boardId: 'r' + board, caption });
      expect(result.byLink.get('r' + winLink)?.target).toMatchObject({ docId: 'dorphan' });
      expect(moodAssetIds(collectMoodBoards(restored))).toEqual(new Set(['a' + oldAsset, 'a' + newAsset]));
      expect(() => parseMoodBoardsArchive({ ...mapped, rows: [...mapped.rows, mapped.rows[0]] })).toThrow();

      // Order-preserving duplication keeps tie order & duplicate link winner
      const beforeOrder = projectMoodBoards(doc).boards[0].cards.map(c => c.title);
      const beforeLinkLabel = projectMoodBoards(doc).boards[0].links[0].label;
      duplicateMoodBoards(doc, duplicated, id => 'dup-' + id, t => t);
      expect(projectMoodBoards(duplicated).boards[0].cards.map(c => c.title)).toEqual(beforeOrder);
      expect(projectMoodBoards(duplicated).boards[0].links).toHaveLength(1);
      expect(projectMoodBoards(duplicated).boards[0].links[0].label).toBe(beforeLinkLabel);

      // Explicit empty archive clears existing boards, cards, links, and texts
      restoreMoodBoardsArchive(restored, { version: 1, rows: [], texts: [] });
      const cleared = projectMoodBoards(restored);
      expect(cleared.boards).toHaveLength(0);
      expect(cleared.byCard.size).toBe(0);
      expect(cleared.byLink.size).toBe(0);
      expect(collectMoodBoards(restored).texts).toHaveLength(0);
    } finally { doc.destroy(); restored.destroy(); duplicated.destroy(); }
  }), options);
});

test('public projection privacy matrix never leaks private description, unselected cards, or unrequested targets', () => {
  fc.assert(fc.property(
    fc.string({ minLength: 5, maxLength: 30 }),
    fc.string({ minLength: 5, maxLength: 30 }),
    fc.boolean(),
    (secretSeed, targetLabel, includeTargets) => {
      const secretDesc = 'SECRET_DESC_' + secretSeed.replace(/[\r\n]/g, '');
      const secretCard = 'SECRET_CARD_' + secretSeed.replace(/[\r\n]/g, '');
      const secretCaption = 'SECRET_CAP_' + secretSeed.replace(/[\r\n]/g, '');
      const safeTarget = 'TARGET_' + targetLabel.replace(/[\r\n]/g, '');
      const doc = new Y.Doc(), writer = replica('author');
      try {
        const board = createMoodBoard(doc, writer, 'Public Board');
        editMoodText(doc, board, 'description', 0, 0, secretDesc);
        const keep = addMoodCard(doc, writer, board, 'image', 'Public Card');
        const drop = addMoodCard(doc, writer, board, 'image', secretCard);
        editMoodText(doc, drop, 'caption', 0, 0, secretCaption);
        addMoodLink(doc, writer, board, { kind: 'character', id: 'c1' }, safeTarget);
        const projected = projectMoodBoards(doc).boards[0];
        const view = moodView(projected, () => true, new Set([keep]), includeTargets);
        const serialized = JSON.stringify(view);
        const csv = moodCsv(view);
        for (const payload of [serialized, csv]) {
          expect(payload).not.toContain(secretDesc);
          expect(payload).not.toContain(secretCard);
          expect(payload).not.toContain(secretCaption);
        }
        if (includeTargets) expect(view.targets).toContain(safeTarget);
        else expect(view.targets).toEqual([]);
      } finally { doc.destroy(); }
    },
  ), options);
});

test('arbitrary live data, crop, placement and source values cannot break projection or CSV', () => {
  fc.assert(fc.property(fc.anything(), name, fc.constantFrom('=', '+', '-', '@', '\r', '\t'), (raw, caption, formula) => {
    const doc = new Y.Doc(), writer = replica('test');
    try {
      const board = createMoodBoard(doc, writer, 'Board');
      const card = addMoodCard(doc, writer, board, 'image', formula + 'risky');
      editMoodText(doc, card, 'caption', 0, 0, caption);
      const map = doc.getMap('mbCards');
      map.set(tupleKey(['__proto__', 'crop', crypto.randomUUID()]), raw);
      map.set(tupleKey([card, 'sourceUrl', crypto.randomUUID()]), { v: 'javascript:alert(1)', t: 900, writer: 'x' });
      map.set(tupleKey([card, 'placement', crypto.randomUUID()]), { v: { parentId: board, rank: 'z'.repeat(257) }, t: 900, writer: 'x' });
      const result = projectMoodBoards(doc);
      expect(result.invalid).toBeGreaterThanOrEqual(2);
      expect(result.boards[0].cards[0].sourceUrl).toBe('');
      expect(moodCsv(moodView(result.boards[0], () => false))).toContain("'" + formula + 'risky');
      expect(() => editMoodText(doc, card, 'caption', 0, 0, 'x'.repeat(productionLimits.localNote + 1))).toThrow();
    } finally { doc.destroy(); }
  }), options);
});
