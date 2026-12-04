import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { expect, test } from 'vitest';
import {
  addScheduleScene, createSchedule, createShootDay, editSchedule, projectSchedule, publicSchedule,
  scheduleCsv, scheduleDayFacts, schedulePdf,
} from '@inkwell/shared/modules/shooting-schedule';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('SC19: PDF, both CSVs and public data include the board’s day facts and warnings', async () => {
  const project = new Y.Doc();
  try {
    const script = parseFountain('INT. STAGE - DAY\n\nReady.');
    const sources = new Map([['script', { name: 'Script', script }]]);
    const replica = { writer: 'qa', clock: 0 };
    const id = createSchedule(project, replica, 'Shoot', ['script']);
    const details = { date: '2026-11-01', generalCall: { minute: 90, dayOffset: 0, fold: null } };
    const first = createShootDay(project, replica, id, 'Fold unresolved', 'America/Toronto', undefined, details);
    createShootDay(project, replica, id, 'Fold resolved', 'America/Toronto', undefined,
      { ...details, generalCall: { ...details.generalCall, fold: 'later' } });
    const readBoard = () => projectSchedule(project, sources).boards[0];
    const original = readBoard();
    const scene = original.available[0];
    addScheduleScene(project, replica, original, scene, first, null);
    addScheduleScene(project, replica, readBoard(), scene, first, { label: 'Insert', eighths: 8 });
    editSchedule(project, replica, [['scDays', first, 'primaryLocationId', 'removed']]);

    const board = readBoard();
    const bytes = await schedulePdf(board, file => readFileSync(new URL('../fonts/' + file, import.meta.url)));
    const pdf = execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' }).replace(/\s+/g, ' ');
    const shared = publicSchedule(board);
    const csvs = [scheduleCsv(board), scheduleCsv(board, true)];
    expect(scheduleDayFacts(board.days[0]).warnings).toHaveLength(3);
    expect(scheduleDayFacts(board.days[1]).call).toContain('01:30');
    for (const day of board.days) {
      const facts = scheduleDayFacts(day);
      expect(shared.days.find(row => row.id === day.id)).toMatchObject(facts);
      for (const text of [facts.summary, facts.call, ...facts.warnings].filter(Boolean)) {
        expect(pdf).toContain(text);
        for (const csv of csvs) expect(csv).toContain(text);
      }
    }
  } finally {
    project.destroy();
  }
});
