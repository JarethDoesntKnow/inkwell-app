import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  createCallSheet, editCallSheet, projectCallSheets, publicCallSheet, readCallSheetRegisters, refreshCallSheet,
  weatherSite, type WeatherSnapshot,
} from '@inkwell/shared/modules/call-sheets';
import { addScheduleScene, createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const options = { numRuns: Number(process.env.FUZZ_RUNS || 150), seed: Number(process.env.FUZZ_SEED || 582171) };
const replica = (writer: string) => ({ writer, clock: 0 });
const sheet = (doc: Y.Doc) => projectCallSheets(doc).sheets[0];

function fixture(docIds: string[] = []) {
  const original = new Y.Doc();
  const owner = replica('owner');
  const schedule = createSchedule(original, owner, 'QA schedule', docIds);
  createShootDay(original, owner, schedule, 'Stage', 'America/Toronto', undefined, { date: '2026-11-01' });
  const day = projectSchedule(original).days[0];
  createCallSheet(original, owner, day);
  return { original, day, owner };
}

function peers(original: Y.Doc, count: number) {
  const baseline = Y.encodeStateAsUpdate(original);
  return Array.from({ length: count }, () => {
    const peer = new Y.Doc();
    Y.applyUpdate(peer, baseline);
    return peer;
  });
}

function mergePeers(original: Y.Doc, converged: Y.Doc, ordered: Y.Doc[]) {
  const vector = Y.encodeStateVector(original);
  for (const peer of ordered) Y.applyUpdate(converged, Y.encodeStateAsUpdate(peer, vector));
}

function versions(doc: Y.Doc, field: string) {
  return readCallSheetRegisters(doc).maps.get('csSheets')!.get(sheet(doc).id)!.get(field)!;
}

test('concurrent refreshes yield one current source and preserve both operation histories', () => {
  fc.assert(fc.property(fc.constantFrom('Main unit', 'Second unit', 'Night unit'), fc.boolean(), (unit, reverse) => {
    const { original, day } = fixture();
    const [left, right, converged] = peers(original, 3);
    try {
      for (const [peer, writer] of [[left, 'left'], [right, 'right']] as const) {
        refreshCallSheet(peer, replica(writer), sheet(peer), { ...day, unit }, { source: true, call: false, newCast: false });
      }
      mergePeers(original, converged, reverse ? [right, left] : [left, right]);
      expect(projectCallSheets(converged).sheets).toHaveLength(1);
      expect(sheet(converged).source).toEqual(sheet(left).source);
      expect(sheet(converged).source).toEqual(sheet(right).source);
      expect(versions(converged, 'source').slice(0, 2).map(entry => entry.writer)).toEqual(['right', 'left']);
    } finally {
      [original, left, right, converged].forEach(doc => doc.destroy());
    }
  }), options);
});

test('concurrent cast suggestions flag two rows even if only one peer has resolved the character', () => {
  const script = parseFountain('INT. STAGE - DAY\n\nThe crew waits.\n\nMAYA\nReady.');
  const sources = new Map([['script', { name: 'Coverage', script }]]);
  fc.assert(fc.property(fc.uuid(), fc.boolean(), (characterId, reverse) => {
    const { original, day, owner } = fixture(['script']);
    const board = projectSchedule(original, sources).boards[0];
    addScheduleScene(original, owner, board, board.available[0], day.id, null);
    const [linked, unresolved, converged] = peers(original, 3);
    try {
      linked.getMap('characters').set(characterId, { id: characterId, name: 'MAYA', actor: 'Maya actor' });
      for (const [peer, id] of [[linked, characterId], [unresolved, null]] as const) {
        const updatedDay = projectSchedule(peer, sources).days[0];
        expect(updatedDay.totals.cast).toMatchObject([{ name: 'MAYA', characterId: id }]);
        refreshCallSheet(peer, replica(id ?? 'unresolved'), sheet(peer), updatedDay, { source: true, call: false, newCast: true });
      }
      mergePeers(original, converged, reverse ? [unresolved, linked] : [linked, unresolved]);
      const merged = sheet(converged);
      expect(merged.recipients.map(row => [row.job, row.characterIds.length])).toEqual(expect.arrayContaining([
        ['MAYA', 0], ['MAYA', 1],
      ]));
      expect(merged.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/duplicate.*maya/i)]));
    } finally {
      [original, linked, unresolved, converged].forEach(doc => doc.destroy());
    }
  }), options);
});

test.each([false, true])('concurrent forecast acceptance projects one forecast and flags disagreements (different forecasts: %s)', different => {
  fc.assert(fc.property(fc.integer({ min: -40, max: 39 }), fc.boolean(), (lowC, reverse) => {
    const { original } = fixture();
    const [left, right, converged] = peers(original, 3);
    try {
      const forecast: WeatherSnapshot = {
        source: 'provider', provider: 'qa-provider', observedAt: null, fetchedAt: '2026-11-01T08:00:00.000Z',
        forecastDate: '2026-11-01', timezone: 'America/Toronto', summary: 'Toronto forecast',
        lowC, highC: lowC + 1, precipProbability: null, windKph: null, attribution: 'QA provider', stale: false,
      };
      for (const [peer, writer] of [[left, 'left'], [right, 'right']] as const) {
        const draft = sheet(peer);
        editCallSheet(peer, replica(writer), [
          ['csSheets', draft.id, 'weather', different && writer === 'left' ? { ...forecast, summary: 'Stage forecast' } : forecast],
          ['csSheets', draft.id, 'weatherMode', 'provider'],
          ['csSheets', draft.id, 'weatherSite', weatherSite(draft)],
        ]);
      }
      mergePeers(original, converged, reverse ? [right, left] : [left, right]);
      const merged = sheet(converged);
      expect(merged.weather).toEqual(forecast);
      expect(publicCallSheet(merged, null, null)?.weather?.summary).toBe('Toronto forecast');
      if (different) {
        expect(versions(converged, 'weather').slice(0, 2).map(version => version.v)).toEqual([
          forecast, { ...forecast, summary: 'Stage forecast' },
        ]);
        expect(merged.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/(concurrent|conflicting|conflict).*weather|weather.*(concurrent|conflicting|conflict)/i)]));
      }
    } finally {
      [original, left, right, converged].forEach(doc => doc.destroy());
    }
  }), options);
});
