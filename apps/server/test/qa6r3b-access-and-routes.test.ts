import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { tupleKey, type Replica } from '@inkwell/shared/kernel';
import {
  addContactRecord,
  collectContacts,
  contactText,
  editContacts,
  mergeContacts,
  projectContacts,
  restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow,
  createCallSheet,
  daySource,
  draftDigest,
  editCallSheet,
  projectCallSheets,
  publicContactBasis,
  readCallSheetRegisters,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { contactsGuard } from '../src/modules/contacts/guard.js';
import { callSheetGuard } from '../src/modules/call-sheets/guard.js';

let weatherFetchHook: ((url: URL | string) => Promise<Response>) | null = null;
const realFetch = globalThis.fetch;

vi.hoisted(() => {
  process.env.DB_FILE = ':memory:';
  process.env.BACKUP_ENABLED = '0';
  process.env.CALL_SHEET_WEATHER_URL = 'https://weather.qa6r3b.test/forecast';
  process.env.CALL_SHEET_WEATHER_RETENTION_MS = '0';
});

vi.stubGlobal('fetch', (input: URL | RequestInfo, init?: RequestInit) => {
  if (weatherFetchHook && String(input).startsWith('https://weather.qa6r3b.test/')) {
    return weatherFetchHook(input as URL | string);
  }
  return realFetch(input, init);
});

const { app } = await import('../src/index.js');
const { db, hashPassword } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { generationFor, hocuspocus, saveState } = await import('../src/collab.js');

const PROJECT_ID = 'qa6r3b-server-proj';
const DOC_NAME = 'project:' + PROJECT_ID;
const CONTACTS_BASE = '/api/projects/' + PROJECT_ID + '/contacts/';
const CS_BASE = '/api/projects/' + PROJECT_ID + '/callsheets';

const SENTINEL_PRIV_PHONE_A = '+1-555-QA6R3B-PRIV-A';
const SENTINEL_PRIV_EMAIL_A = 'qa6r3b-priv-a@private.test';
const SENTINEL_PUB_PHONE_B = '+1-555-QA6R3B-PUB-B';
const SENTINEL_PUB_EMAIL_B = 'qa6r3b-pub-b@public.test';
const SENTINEL_NOTES_A = 'QA6R3B-PRIVATE-NOTES-A';
const SENTINEL_NOTES_B = 'QA6R3B-PRIVATE-NOTES-B';
const SENTINEL_SHEET_PRIV = 'QA6R3B-SHEET-PRIVATE-NOTE';
const SENTINEL_RECIP1_PHONE = '+1-555-QA6R3B-RECIP1';
const SENTINEL_RECIP2_PHONE = '+1-555-QA6R3B-RECIP2';
const SENTINEL_UNAPPROVED_PHONE = '+1-555-QA6R3B-UNAPPROVED';

const cookies = new Map<string, string>();
const tokens = new Map<string, string>();

const req = (path: string, user: string | null, init?: RequestInit) =>
  app.request(path, {
    ...init,
    headers: {
      ...(user && cookies.has(user) ? { Cookie: cookies.get(user)! } : {}),
      ...(init?.headers ?? {}),
    },
  });

function pdfText(bytes: ArrayBuffer): string {
  return execFileSync('pdftotext', ['-', '-'], {
    input: Buffer.from(bytes),
    encoding: 'utf8',
  });
}

function buildFixtureDoc() {
  const doc = new Y.Doc();
  const rep: Replica = { writer: 'qa6r3b-fixture', clock: 0 };
  const today = new Date().toISOString().slice(0, 10);
  const scheduleId = createSchedule(doc, rep, 'Main Schedule');
  const dayId = createShootDay(doc, rep, scheduleId, 'Day 1', 'America/Los_Angeles', undefined, { date: today });
  const day = projectSchedule(doc, new Map()).days.find(d => d.id === dayId)!;
  const sheetId = createCallSheet(doc, rep, day);
  doc.getText(`pptext:${tupleKey(['callsheets', sheetId, 'privateNotes'])}`).insert(0, SENTINEL_SHEET_PRIV);
  doc.getText(`pptext:${tupleKey(['callsheets', sheetId, 'notices'])}`).insert(0, 'PUBLIC-APPROVED-NOTICE');

  const personA = addContactRecord(
    doc,
    rep,
    'ctPeople',
    {
      displayName: 'Alex Private',
      workPhone: SENTINEL_PRIV_PHONE_A,
      workEmail: SENTINEL_PRIV_EMAIL_A,
      company: 'Private Co',
      allowPublicPhone: false,
      allowPublicEmail: false,
    },
    undefined,
    '00000000-0000-4000-8000-000000000001',
  );
  doc.getText(contactText(personA)).insert(0, SENTINEL_NOTES_A);

  const personB = addContactRecord(
    doc,
    rep,
    'ctPeople',
    {
      displayName: 'Alex Public',
      workPhone: SENTINEL_PUB_PHONE_B,
      workEmail: SENTINEL_PUB_EMAIL_B,
      company: 'Public Co',
      allowPublicPhone: true,
      allowPublicEmail: true,
    },
    undefined,
    '00000000-0000-4000-8000-000000000002',
  );
  doc.getText(contactText(personB)).insert(0, SENTINEL_NOTES_B);

  // Raise A's clock so A's unapproved phone/email win on merge
  editContacts(doc, rep, [
    ['ctPeople', personA, 'workPhone', SENTINEL_PRIV_PHONE_A],
    ['ctPeople', personA, 'workEmail', SENTINEL_PRIV_EMAIL_A],
  ]);

  const recip1 = addSheetRow(doc, rep, sheetId, 'csRecipients', {
    displayName: 'Crew One',
    department: 'Camera',
    job: 'DP',
    phone: SENTINEL_RECIP1_PHONE,
    email: 'recip1@private.test',
    contactId: personA,
  });
  addSheetRow(doc, rep, sheetId, 'csRecipients', {
    displayName: 'Crew Two',
    department: 'Sound',
    job: 'Mixer',
    phone: SENTINEL_RECIP2_PHONE,
    email: 'recip2@private.test',
    contactId: personB,
  });

  const approvedCard = addSheetRow(doc, rep, sheetId, 'csPublicContacts', {
    contactId: personB,
    label: 'Production Office',
    phone: SENTINEL_PUB_PHONE_B,
    email: SENTINEL_PUB_EMAIL_B,
    approved: false,
  });
  const pcRegs = readCallSheetRegisters(doc).maps.get('csPublicContacts')!;
  editCallSheet(doc, rep, [
    ['csPublicContacts', approvedCard, 'approved', true],
    [
      'csPublicContacts',
      approvedCard,
      'approval',
      {
        label: 'Production Office',
        phone: SENTINEL_PUB_PHONE_B,
        email: SENTINEL_PUB_EMAIL_B,
        basis: publicContactBasis(pcRegs, approvedCard),
      },
    ],
  ]);

  addSheetRow(doc, rep, sheetId, 'csPublicContacts', {
    contactId: personA,
    label: 'Unapproved Card',
    phone: SENTINEL_UNAPPROVED_PHONE,
    email: SENTINEL_PRIV_EMAIL_A,
    approved: false,
  });

  return { doc, rep, scheduleId, dayId, sheetId, personA, personB, recip1, approvedCard, today };
}

async function publishBodyFor(doc: Y.Doc, dayId: string, sheetId: string, key = crypto.randomUUID()) {
  const day = projectSchedule(doc, new Map()).days.find(d => d.id === dayId)!;
  const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
  return {
    key,
    draftHash: await draftDigest(sheet),
    dayHash: daySource(day).sourceHash,
    acknowledge: true,
  };
}

function resetMembers() {
  db.prepare("UPDATE users SET disabled = 0, is_admin = 0 WHERE id IN ('owner','editor','viewer','outsider')").run();
  db.prepare("UPDATE users SET disabled = 0, is_admin = 1 WHERE id = 'admin'").run();
  db.prepare("UPDATE projects SET owner_id = 'owner', password_hash = NULL, deleted = 0 WHERE id = ?").run(PROJECT_ID);
  db.prepare('DELETE FROM project_members WHERE project_id = ?').run(PROJECT_ID);
  const add = db.prepare('INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?,?,?,1)');
  add.run(PROJECT_ID, 'editor', 'editor');
  add.run(PROJECT_ID, 'viewer', 'viewer');
}

function resetCallSheetTables() {
  db.prepare('DELETE FROM call_sheet_grants WHERE projectId = ?').run(PROJECT_ID);
  db.prepare('DELETE FROM call_sheet_releases WHERE projectId = ?').run(PROJECT_ID);
}

beforeAll(() => {
  const insert = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,?,1)');
  for (const [id, admin] of [
    ['owner', 0],
    ['editor', 0],
    ['viewer', 0],
    ['admin', 1],
    ['outsider', 0],
  ] as const) {
    insert.run(id, id + '@qa6r3b.test', id, 'unused', admin);
    const token = createSession(id);
    tokens.set(id, token);
    cookies.set(id, 'inkwell_session=' + token);
  }
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(
    PROJECT_ID,
    'QA6R3B Project',
    'owner',
  );
});

beforeEach(() => {
  weatherFetchHook = null;
  resetMembers();
  resetCallSheetTables();
});

afterAll(() => {
  vi.unstubAllGlobals();
  db.close();
});

describe('#1 (CT6, CT7, CT16): member-only contact details & public call sheet sentinels across lifecycle', () => {
  test('only project members access Contacts; default CSV/PDF omit unrequested phone/email and notes; public JSON+PDF stay clean across merge, undo, conflict resolution, and archive restore', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);

      // 1. Access control on Contacts endpoints
      for (const path of ['csv', 'pdf', 'archive']) {
        expect((await req(CONTACTS_BASE + path, null)).status, `anon ${path}`).toBe(401);
        expect((await req(CONTACTS_BASE + path, 'outsider')).status, `outsider ${path}`).toBe(403);
        expect((await req(CONTACTS_BASE + path, 'viewer')).status, `viewer ${path}`).toBe(200);
        expect((await req(CONTACTS_BASE + path, 'editor')).status, `editor ${path}`).toBe(200);
      }

      // Default Contacts CSV & PDF omit private phone, email, and production notes
      const defaultCsv = await (await req(CONTACTS_BASE + 'csv', 'viewer')).text();
      expect(defaultCsv).toContain('Alex Private');
      expect(defaultCsv).not.toContain(SENTINEL_PRIV_PHONE_A);
      expect(defaultCsv).not.toContain(SENTINEL_PRIV_EMAIL_A);
      expect(defaultCsv).not.toContain(SENTINEL_NOTES_A);

      const defaultPdfText = pdfText(await (await req(CONTACTS_BASE + 'pdf', 'viewer')).arrayBuffer());
      expect(defaultPdfText).toContain('Alex Private');
      expect(defaultPdfText).not.toContain(SENTINEL_PRIV_PHONE_A);
      expect(defaultPdfText).not.toContain(SENTINEL_PRIV_EMAIL_A);
      expect(defaultPdfText).not.toContain(SENTINEL_NOTES_A);

      const fullPdfText = pdfText(await (await req(CONTACTS_BASE + 'pdf?phone=true&email=true', 'viewer')).arrayBuffer());
      expect(fullPdfText).toContain(SENTINEL_PRIV_PHONE_A);
      expect(fullPdfText).toContain(SENTINEL_PRIV_EMAIL_A);
      expect(fullPdfText).not.toContain(SENTINEL_NOTES_A);

      const verifyPublicRelease = async (stage: string) => {
        saveState(DOC_NAME, fx.doc);
        const pubRes = await req(`${CS_BASE}/${fx.sheetId}/publish`, 'editor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(await publishBodyFor(fx.doc, fx.dayId, fx.sheetId)),
        });
        expect(pubRes.status, `${stage}: publish`).toBe(200);
        const { release } = (await pubRes.json()) as { release: { id: string } };

        for (const recipientId of [null, fx.recip1]) {
          const grantRes = await req(`${CS_BASE}/releases/${release.id}/grants`, 'editor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipientId }),
          });
          expect(grantRes.status, `${stage}: grant`).toBe(200);
          const { grant } = (await grantRes.json()) as { grant: { url: string } };
          const token = grant.url.split('/').at(-1)!;

          const jsonRes = await req(`/api/public/callsheets/${token}/view`, null);
          expect(jsonRes.status, `${stage}: public json`).toBe(200);
          const jsonText = await jsonRes.text();

          const pdfRes = await req(`/api/public/callsheets/${token}/pdf`, null);
          expect(pdfRes.status, `${stage}: public pdf`).toBe(200);
          const extractedPdf = pdfText(await pdfRes.arrayBuffer());

          for (const [kind, content] of [
            ['json', jsonText],
            ['pdf', extractedPdf],
          ] as const) {
            expect(content, `${stage} ${kind}: priv phone A`).not.toContain(SENTINEL_PRIV_PHONE_A);
            expect(content, `${stage} ${kind}: priv email A`).not.toContain(SENTINEL_PRIV_EMAIL_A);
            expect(content, `${stage} ${kind}: notes A`).not.toContain(SENTINEL_NOTES_A);
            expect(content, `${stage} ${kind}: notes B`).not.toContain(SENTINEL_NOTES_B);
            expect(content, `${stage} ${kind}: sheet private notes`).not.toContain(SENTINEL_SHEET_PRIV);
            expect(content, `${stage} ${kind}: recip1 phone`).not.toContain(SENTINEL_RECIP1_PHONE);
            expect(content, `${stage} ${kind}: recip2 phone`).not.toContain(SENTINEL_RECIP2_PHONE);
            expect(content, `${stage} ${kind}: unapproved card`).not.toContain(SENTINEL_UNAPPROVED_PHONE);
            expect(content, `${stage} ${kind}: approved public phone`).toContain(SENTINEL_PUB_PHONE_B);
            expect(content, `${stage} ${kind}: approved public email`).toContain(SENTINEL_PUB_EMAIL_B);
            if (recipientId === null) {
              expect(content, `${stage} ${kind}: general hides recip1`).not.toContain('Crew One');
            } else {
              expect(content, `${stage} ${kind}: recipient shows self`).toContain('Crew One');
              expect(content, `${stage} ${kind}: recipient hides other`).not.toContain('Crew Two');
            }
          }
        }
      };

      const archiveBeforeMerge = collectContacts(fx.doc);
      await verifyPublicRelease('initial');

      // Stage 2: Merge A + B (permissions reset on winning unapproved phone/email)
      const mergeOrigin = Symbol('merge');
      const undo = new Y.UndoManager([fx.doc.getMap('ctPeople'), fx.doc.getMap('ctPersonForwards')], {
        trackedOrigins: new Set([mergeOrigin]),
      });
      mergeContacts(fx.doc, fx.rep, fx.personA, fx.personB, mergeOrigin);
      expect(projectContacts(fx.doc).byPerson.get(fx.personA)?.allowPublicPhone).toBe(false);
      await verifyPublicRelease('after-merge');

      // Stage 3: Undo merge
      undo.undo();
      expect(projectContacts(fx.doc).people).toHaveLength(2);
      await verifyPublicRelease('after-merge-undo');

      // Stage 4: Conflict resolution on merged contact
      mergeContacts(fx.doc, fx.rep, fx.personA, fx.personB);
      const fork = new Y.Doc();
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(fx.doc));
      editContacts(fx.doc, fx.rep, [['ctPeople', fx.personA, 'workPhone', '+1-555-CONFLICT-A']]);
      editContacts(fork, { writer: 'coord-2', clock: 5 }, [['ctPeople', fx.personA, 'workPhone', '+1-555-CONFLICT-B']]);
      Y.applyUpdate(fx.doc, Y.encodeStateAsUpdate(fork));
      fork.destroy();
      editContacts(fx.doc, fx.rep, [['ctPeople', fx.personA, 'workPhone', '+1-555-CONFLICT-B']]);
      await verifyPublicRelease('after-conflict-resolution');

      // Stage 5: Contacts archive restore
      restoreContactsArchive(fx.doc, archiveBeforeMerge);
      await verifyPublicRelease('after-archive-restore');

      undo.destroy();
    } finally {
      fx.doc.destroy();
    }
  });
});

describe('#2 (CT8): viewer cannot invoke Keep/Use, merge, or archive restore over HTTP or raw sync', () => {
  test('viewer receives 403 on all Contacts & Call Sheets write/admin routes', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const contactsArch = await (await req(CONTACTS_BASE + 'archive', 'owner')).json();
      const csArch = await (await req(CS_BASE + '/archive', 'owner')).json();

      // Publish & create grant as editor so we have real IDs to attack as viewer
      const pubRes = await req(`${CS_BASE}/${fx.sheetId}/publish`, 'editor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await publishBodyFor(fx.doc, fx.dayId, fx.sheetId)),
      });
      expect(pubRes.status).toBe(200);
      const pub = (await pubRes.json()) as { release: { id: string } };
      const grantRes = await req(`${CS_BASE}/releases/${pub.release.id}/grants`, 'editor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientId: null }),
      });
      expect(grantRes.status).toBe(200);
      const grant = (await grantRes.json()) as { grant: { id: string } };

      // Viewer must get 403 on every mutating and editor-only route
      expect(
        (
          await req(CONTACTS_BASE + 'archive', 'viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(contactsArch),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await req(CS_BASE + '/archive', 'viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(csArch),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await req(CS_BASE + '/weather', 'viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ latitude: 34.05, longitude: -118.24, date: fx.today, timezone: 'America/Los_Angeles' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await req(`${CS_BASE}/${fx.sheetId}/publish`, 'viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(await publishBodyFor(fx.doc, fx.dayId, fx.sheetId)),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await req(`${CS_BASE}/releases/${pub.release.id}/grants`, 'viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipientId: null }),
          })
        ).status,
      ).toBe(403);
      expect((await req(`${CS_BASE}/grants/${grant.grant.id}`, 'viewer', { method: 'DELETE' })).status).toBe(403);
      expect((await req(`${CS_BASE}/releases/${pub.release.id}`, 'viewer', { method: 'DELETE' })).status).toBe(403);
      expect((await req(`${CS_BASE}/releases/${pub.release.id}/grants`, 'viewer')).status).toBe(403);
      expect((await req(`${CS_BASE}/weather/configuration`, 'viewer')).status).toBe(403);
    } finally {
      fx.doc.destroy();
    }
  });

  test('raw sync marks viewer connections readOnly, enforces demotion live, and guards reject hostile Keep/Use, merge, and overwrite updates', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const gen = generationFor(DOC_NAME);

      // 1. Hocuspocus onAuthenticate enforces readOnly = true for viewer on project:<id>
      const viewerConfig = { readOnly: false };
      await hocuspocus.configuration.onAuthenticate!({
        documentName: DOC_NAME,
        requestHeaders: new Headers({ cookie: cookies.get('viewer')! }),
        token: `session:${gen}`,
        connectionConfig: viewerConfig,
      } as never);
      expect(viewerConfig.readOnly).toBe(true);

      // Editor starts writable, then demotion to viewer flips readOnly = true on next message
      const editorConfig = { readOnly: false };
      const editorCtx = await hocuspocus.configuration.onAuthenticate!({
        documentName: DOC_NAME,
        requestHeaders: new Headers({ cookie: cookies.get('editor')! }),
        token: `session:${gen}`,
        connectionConfig: editorConfig,
      } as never);
      expect(editorConfig.readOnly).toBe(false);

      db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
      const liveConn = { readOnly: false, sendStateless: vi.fn() };
      await hocuspocus.configuration.beforeHandleMessage!({
        connection: liveConn,
        context: editorCtx,
        documentName: DOC_NAME,
      } as never);
      expect(liveConn.readOnly).toBe(true);

      // Removal revokes sync access immediately
      db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
      await expect(
        hocuspocus.configuration.beforeHandleMessage!({
          connection: liveConn,
          context: editorCtx,
          documentName: DOC_NAME,
        } as never),
      ).rejects.toThrow(/access revoked/i);

      // 2. Contacts & Call Sheets guards reject invalid Keep/Use supersedes, cross-user op overwrite/deletion, and bad merges
      const guard = contactsGuard(true);
      const csGuard = callSheetGuard(true);

      // Cross-user operation deletion (trying to erase another editor's field op as a hostile Keep/Use/restore)
      const base = new Y.Doc({ gc: false });
      const opId = '00000000-0000-4000-8000-000000000099';
      base.getMap('ctPeople').set(tupleKey([fx.personA, 'workPhone', opId]), {
        v: '+1-555-ORIGINAL',
        t: 1,
        writer: 'editor-1',
        supersedes: [],
      });
      const owners = new Map<number, { id: string }>([[base.clientID, { id: 'editor-1' }]]);

      const attacker = new Y.Doc({ gc: false });
      Y.applyUpdate(attacker, Y.encodeStateAsUpdate(base));
      attacker.getMap('ctPeople').delete(tupleKey([fx.personA, 'workPhone', opId]));
      const deleteUpdate = Y.encodeStateAsUpdate(attacker, Y.encodeStateVector(base));
      expect(() =>
        guard({ document: base, structs: [], update: deleteUpdate, owners, userId: 'attacker' } as never),
      ).toThrow(/Cannot remove someone else/);
      attacker.destroy();

      // Hostile malformed Keep/Use supersedes (non-UUID supersedes entry)
      const badSupersede = new Y.Doc({ gc: false });
      Y.applyUpdate(badSupersede, Y.encodeStateAsUpdate(base));
      badSupersede.getMap('ctPeople').set(tupleKey([fx.personA, 'workPhone', '00000000-0000-4000-8000-000000000101']), {
        v: '+1-555-SPOOF',
        t: 2,
        writer: 'attacker',
        supersedes: ['not-a-uuid'],
      });
      expect(() =>
        guard({
          document: base,
          structs: [],
          update: Y.encodeStateAsUpdate(badSupersede, Y.encodeStateVector(base)),
          owners,
          userId: 'attacker',
        } as never),
      ).toThrow(/Invalid Contacts field operation/);
      badSupersede.destroy();

      // Hostile merge forward with invalid boolean value (must be true)
      const badMerge = new Y.Doc({ gc: false });
      Y.applyUpdate(badMerge, Y.encodeStateAsUpdate(base));
      badMerge.getMap('ctPersonForwards').set(tupleKey([fx.personB, fx.personA, '00000000-0000-4000-8000-000000000102']), {
        v: false,
        t: 1,
        writer: 'attacker',
        supersedes: [],
      });
      expect(() =>
        guard({
          document: base,
          structs: [],
          update: Y.encodeStateAsUpdate(badMerge, Y.encodeStateVector(base)),
          owners,
          userId: 'attacker',
        } as never),
      ).toThrow(/Invalid Contacts field operation/);
      badMerge.destroy();

      // Call Sheet guard rejects invalid supersedes in csPublicContacts
      const badCs = new Y.Doc({ gc: false });
      Y.applyUpdate(badCs, Y.encodeStateAsUpdate(fx.doc));
      badCs.getMap('csPublicContacts').set(tupleKey([fx.approvedCard, 'approved', '00000000-0000-4000-8000-000000000103']), {
        v: true,
        t: 99,
        writer: 'attacker',
        supersedes: ['bad-id'],
      });
      expect(() =>
        csGuard({
          document: fx.doc,
          structs: [],
          update: Y.encodeStateAsUpdate(badCs, Y.encodeStateVector(fx.doc)),
          owners: new Map(),
          userId: 'attacker',
        } as never),
      ).toThrow();
      badCs.destroy();
      base.destroy();
    } finally {
      fx.doc.destroy();
    }
  });
});

describe('#5 (CT12): role change during a request is honored on EVERY Contacts and Call Sheets write route', () => {
  async function sendStreamingAndMutateRole(
    path: string,
    user: string,
    payload: unknown,
    mutateRole: () => void,
  ): Promise<Response> {
    let started!: () => void;
    const reading = new Promise<void>(resolve => {
      started = resolve;
    });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const raw = new Request('http://localhost' + path, {
      method: 'POST',
      headers: { Cookie: cookies.get(user)!, 'Content-Type': 'application/json' },
      body,
      duplex: 'half',
    } as RequestInit);
    const realGetReader = body.getReader.bind(body);
    Object.defineProperty(body, 'getReader', {
      value() {
        started();
        return realGetReader();
      },
    });

    const pending = app.request(raw);
    expect(await Promise.race([reading.then(() => 'reading'), pending.then(r => r.status)])).toBe('reading');
    mutateRole();
    controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
    controller.close();
    return pending;
  }

  test('1. POST /contacts/archive honors mid-request demotion (streaming body + withDoc)', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const original = await (await req(CONTACTS_BASE + 'archive', 'owner')).json();
      const empty = structuredClone(original);
      empty.contacts.rows = [];

      const gen0 = generationFor(DOC_NAME);
      const res1 = await sendStreamingAndMutateRole(CONTACTS_BASE + 'archive', 'owner', empty, () => {
        db.prepare("UPDATE projects SET owner_id = 'editor' WHERE id = ?").run(PROJECT_ID);
        db.prepare("INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,'owner','editor',1)").run(PROJECT_ID);
      });
      expect(res1.status).toBe(403);
      expect(generationFor(DOC_NAME)).toBe(gen0);

      resetMembers();
      const realOpen = hocuspocus.openDirectConnection.bind(hocuspocus);
      const spy = vi.spyOn(hocuspocus, 'openDirectConnection').mockImplementationOnce(async (...args) => {
        db.prepare("UPDATE projects SET owner_id = 'editor' WHERE id = ?").run(PROJECT_ID);
        return realOpen(...args);
      });
      try {
        const res2 = await req(CONTACTS_BASE + 'archive', 'owner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(empty),
        });
        expect(res2.status).toBe(403);
        expect(generationFor(DOC_NAME)).toBe(gen0);
      } finally {
        spy.mockRestore();
      }
    } finally {
      fx.doc.destroy();
    }
  });

  test('2. POST /callsheets/archive honors mid-request demotion (streaming body + withDoc)', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const archive = await (await req(CS_BASE + '/archive', 'owner')).json();

      const gen0 = generationFor(DOC_NAME);
      const res1 = await sendStreamingAndMutateRole(CS_BASE + '/archive', 'owner', archive, () => {
        db.prepare("UPDATE projects SET owner_id = 'editor' WHERE id = ?").run(PROJECT_ID);
        db.prepare("INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,'owner','editor',1)").run(PROJECT_ID);
      });
      expect(res1.status).toBe(403);
      expect(generationFor(DOC_NAME)).toBe(gen0);

      resetMembers();
      const realOpen = hocuspocus.openDirectConnection.bind(hocuspocus);
      const spy = vi.spyOn(hocuspocus, 'openDirectConnection').mockImplementationOnce(async (...args) => {
        db.prepare("UPDATE projects SET owner_id = 'editor' WHERE id = ?").run(PROJECT_ID);
        return realOpen(...args);
      });
      try {
        const res2 = await req(CS_BASE + '/archive', 'owner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(archive),
        });
        expect(res2.status).toBe(403);
        expect(generationFor(DOC_NAME)).toBe(gen0);
      } finally {
        spy.mockRestore();
      }
    } finally {
      fx.doc.destroy();
    }
  });

  test('3. POST /callsheets/weather honors mid-request demotion during body read AND during async weather fetch', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const weatherBody = { latitude: 34.05, longitude: -118.24, date: fx.today, timezone: 'America/Los_Angeles' };

      // 3a. Demote editor -> viewer during streaming body read
      const res1 = await sendStreamingAndMutateRole(CS_BASE + '/weather', 'editor', weatherBody, () => {
        db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
      });
      expect(res1.status).toBe(403);

      // 3b. Demote editor -> viewer DURING async upstream weather fetch
      resetMembers();
      weatherFetchHook = async () => {
        db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
        return new Response(
          JSON.stringify({
            forecastDate: fx.today,
            timezone: 'America/Los_Angeles',
            summary: 'Sunny',
            lowC: 15,
            highC: 25,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };
      const res2 = await req(CS_BASE + '/weather', 'editor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(weatherBody),
      });
      expect(res2.status).toBe(403);
    } finally {
      fx.doc.destroy();
    }
  });

  test('4. POST /callsheets/:sheetId/publish honors mid-request demotion and user disable', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const body = await publishBodyFor(fx.doc, fx.dayId, fx.sheetId);

      // Demote editor -> viewer during body read
      const res1 = await sendStreamingAndMutateRole(`${CS_BASE}/${fx.sheetId}/publish`, 'editor', body, () => {
        db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
      });
      expect(res1.status).toBe(403);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM call_sheet_releases WHERE projectId = ?').get(PROJECT_ID),
      ).toEqual({ n: 0 });

      // Disable editor during body read
      resetMembers();
      const res2 = await sendStreamingAndMutateRole(`${CS_BASE}/${fx.sheetId}/publish`, 'editor', body, () => {
        db.prepare("UPDATE users SET disabled = 1 WHERE id = 'editor'").run();
      });
      expect(res2.status).toBe(401);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM call_sheet_releases WHERE projectId = ?').get(PROJECT_ID),
      ).toEqual({ n: 0 });
    } finally {
      fx.doc.destroy();
    }
  });

  test('5. POST /callsheets/releases/:releaseId/grants honors mid-request demotion and password lock', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const pubRes = await req(`${CS_BASE}/${fx.sheetId}/publish`, 'owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await publishBodyFor(fx.doc, fx.dayId, fx.sheetId)),
      });
      expect(pubRes.status).toBe(200);
      const pub = (await pubRes.json()) as { release: { id: string } };

      const res1 = await sendStreamingAndMutateRole(
        `${CS_BASE}/releases/${pub.release.id}/grants`,
        'editor',
        { recipientId: null },
        () => {
          db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
        },
      );
      expect(res1.status).toBe(403);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM call_sheet_grants WHERE projectId = ?').get(PROJECT_ID),
      ).toEqual({ n: 0 });

      // Project password-locked during streaming body read
      resetMembers();
      const res2 = await sendStreamingAndMutateRole(
        `${CS_BASE}/releases/${pub.release.id}/grants`,
        'editor',
        { recipientId: null },
        () => {
          db.prepare('UPDATE projects SET password_hash = ? WHERE id = ?').run(hashPassword('secret'), PROJECT_ID);
        },
      );
      expect(res2.status).toBe(423);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM call_sheet_grants WHERE projectId = ?').get(PROJECT_ID),
      ).toEqual({ n: 0 });
    } finally {
      fx.doc.destroy();
    }
  });

  test('6 & 7. DELETE /callsheets/grants/:grantId and DELETE /callsheets/releases/:releaseId honor role demotion, disable, and lock', async () => {
    const fx = buildFixtureDoc();
    try {
      saveState(DOC_NAME, fx.doc);
      const pubRes = await req(`${CS_BASE}/${fx.sheetId}/publish`, 'owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await publishBodyFor(fx.doc, fx.dayId, fx.sheetId)),
      });
      expect(pubRes.status).toBe(200);
      const pub = (await pubRes.json()) as { release: { id: string } };
      const grantRes = await req(`${CS_BASE}/releases/${pub.release.id}/grants`, 'owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientId: null }),
      });
      expect(grantRes.status).toBe(200);
      const grant = (await grantRes.json()) as { grant: { id: string } };

      // Demote editor -> viewer right before DELETE grant and DELETE release
      db.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND user_id = 'editor'").run(PROJECT_ID);
      expect((await req(`${CS_BASE}/grants/${grant.grant.id}`, 'editor', { method: 'DELETE' })).status).toBe(403);
      expect((await req(`${CS_BASE}/releases/${pub.release.id}`, 'editor', { method: 'DELETE' })).status).toBe(403);

      // Verify neither grant nor release was modified
      expect(
        db.prepare('SELECT revokedAt FROM call_sheet_grants WHERE id = ?').get(grant.grant.id),
      ).toEqual({ revokedAt: null });
      expect(
        db.prepare('SELECT archived FROM call_sheet_releases WHERE id = ?').get(pub.release.id),
      ).toEqual({ archived: 0 });

      // Lock project with password
      resetMembers();
      db.prepare('UPDATE projects SET password_hash = ? WHERE id = ?').run(hashPassword('secret'), PROJECT_ID);
      expect((await req(`${CS_BASE}/grants/${grant.grant.id}`, 'editor', { method: 'DELETE' })).status).toBe(423);
      expect((await req(`${CS_BASE}/releases/${pub.release.id}`, 'editor', { method: 'DELETE' })).status).toBe(423);
    } finally {
      fx.doc.destroy();
    }
  });
});

describe('#6 (CT10): malformed live project document cannot crash server Contacts or Call Sheets routes', () => {
  test('corrupt maps, cyclic forwards, wrong text roots, and bad approvals do not crash Contacts routes or Call Sheets exports', async () => {
    const fx = buildFixtureDoc();
    try {
      const doc = fx.doc;
      doc.getMap('ctPeople').set('not-json', { v: 'bad', t: 1, writer: 'x' });
      doc.getMap('ctPeople').set(tupleKey(['__proto__', 'displayName', '00000000-0000-4000-8000-000000000081']), {
        v: 'Bad',
        t: 1,
        writer: 'x',
      });
      doc.getMap('ctPersonForwards').set(tupleKey([fx.personA, fx.personB, '00000000-0000-4000-8000-000000000082']), {
        v: true,
        t: 1,
        writer: 'x',
      });
      doc.getMap('ctPersonForwards').set(tupleKey([fx.personB, fx.personA, '00000000-0000-4000-8000-000000000083']), {
        v: true,
        t: 1,
        writer: 'x',
      });
      doc.getMap(contactText('00000000-0000-4000-8000-000000000084')).set('wrongType', [1, 2, 3]);
      doc.getMap('csPublicContacts').set(tupleKey(['bad-pc', 'approval', '00000000-0000-4000-8000-000000000085']), {
        v: 'not-an-object',
        t: 1,
        writer: 'x',
      });
      doc.getMap('csSheets').set('bad-sheet-key', null);
      saveState(DOC_NAME, doc);

      for (const path of [
        CONTACTS_BASE + 'csv',
        CONTACTS_BASE + 'pdf',
        CONTACTS_BASE + 'archive',
        `${CS_BASE}/${fx.sheetId}/export/pdf`,
        `${CS_BASE}/${fx.sheetId}/export/recipients.csv`,
      ]) {
        const res = await req(path, 'viewer');
        expect([200, 422], `${path} status=${res.status}`).toContain(res.status);
      }
    } finally {
      fx.doc.destroy();
    }
  });

  test('BUG REPRO (#6): GET /callsheets/archive crashes with HTTP 500 instead of 422 on malformed live Call Sheets data', async () => {
    const fx = buildFixtureDoc();
    try {
      fx.doc.getMap('csSheets').set('bad-sheet-key', null);
      saveState(DOC_NAME, fx.doc);
      const res = await req(CS_BASE + '/archive', 'viewer');
      expect(res.status).toBe(422);
    } finally {
      fx.doc.destroy();
    }
  });
});
