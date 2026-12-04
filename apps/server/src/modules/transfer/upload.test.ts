import { describe, expect, test } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import { strToU8, zipSync } from 'fflate';
import { mkLine, type ScriptDoc } from '@inkwell/shared/kernel';
import { installSharedModules } from '@inkwell/shared/modules';
import { importFile } from '@inkwell/shared/modules/transfer';
import { parseUpload } from './upload.js';
import { writeProductionPackage } from './productionPackage.js';

installSharedModules();

async function expect422(promise: Promise<unknown>, label: string) {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  expect(caught, `${label} must reject`).toBeInstanceOf(HTTPException);
  expect((caught as HTTPException).status, `${label} status`).toBe(422);
}

describe('parseUpload magic-byte sniffing and binary rejection (Item 5)', () => {
  const sampleDoc: ScriptDoc = {
    meta: { template: 'feature' },
    blocks: [
      mkLine('scene', 'INT. STUDIO - DAY', 's1'),
      mkLine('action', 'Camera rolls.', 'a1'),
    ],
  };

  test('recognizes valid Inkwell production packages by manifest regardless of filename', async () => {
    const pkg = writeProductionPackage(sampleDoc);
    for (const name of [
      'Coverage.inkwell-production.zip',
      'Coverage.INKWELL-PRODUCTION.ZIP',
      'Coverage.inkwell-production (1).zip',
      'Coverage.zip',
      'renamed.bin',
    ]) {
      const imported = await parseUpload(name, pkg);
      expect(imported.blocks.length, name).toBeGreaterThanOrEqual(2);
    }
  });

  test('returns 422 for unknown non-package zips and corrupt zips', async () => {
    const nonPackageZip = zipSync({ 'readme.txt': strToU8('not an inkwell package') });
    await expect422(parseUpload('random.zip', nonPackageZip), 'non-package zip');
    await expect422(parseUpload('renamed.unknown', nonPackageZip), 'non-package zip with unknown ext');
    await expect422(parseUpload('corrupt.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])), 'corrupt zip');
    await expect422(parseUpload('not-a-zip.zip', strToU8('INT. ROOM - DAY\n\nPlain text pretending to be zip')), 'text named .zip');
  });

  test('never falls through to Fountain for binary inputs', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const nulBytes = new Uint8Array([0x49, 0x4e, 0x54, 0x00, 0x52, 0x4f, 0x4f, 0x4d]);
    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd, 0x80, 0x81]);
    await expect422(parseUpload('image.png', png), 'png');
    await expect422(parseUpload('sneaky.fountain', png), 'png named .fountain');
    await expect422(parseUpload('binary.dat', nulBytes), 'nul bytes');
    await expect422(parseUpload('binary.txt', invalidUtf8), 'invalid utf-8');
    expect(() => importFile('bad.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toThrow();
    expect(() => importFile('bad.bin', png)).toThrow();
  });
});
