import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { tupleKey, type Replica } from '@inkwell/shared/kernel';
import {
  addContactRecord,
  contactText,
  editContacts,
  mergeContacts,
  projectContacts,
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
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

const SHOT_DIR = join(process.env.HOME || ".", ".cache/inkwell-qa/tmp/qa6r3b-shots");
mkdirSync(SHOT_DIR, { recursive: true });

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const contactsView = (page: Page) => page.locator('.contacts-shell:visible').last();

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function connect(page: Page, project: string, document = new Y.Doc(), generation = '0') {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  let gen = generation;
  for (let attempt = 0; attempt < 3; attempt++) {
    let nextGen: string | null = null;
    const provider = new HocuspocusProvider({
      name: 'project:' + project,
      url: `ws://localhost:${process.env.E2E_PORT}/collab`,
      token: session.value + ':' + gen,
      document,
      WebSocketPolyfill: WebSocket,
      onAuthenticationFailed({ reason }) {
        if (typeof reason === 'string' && reason.startsWith('replacement:')) {
          nextGen = reason.slice('replacement:'.length);
        }
      },
    });
    await expect.poll(() => provider.isSynced || nextGen !== null, { timeout: 15_000 }).toBe(true);
    if (provider.isSynced) {
      return {
        document,
        provider,
        close() {
          provider.destroy();
          document.destroy();
        },
      };
    }
    provider.destroy();
    gen = nextGen!;
  }
  throw new Error('Failed to sync project document after generation replacement');
}

function extractPdfText(buf: Buffer): string {
  return execFileSync('pdftotext', ['-', '-'], { input: buf, encoding: 'utf8' });
}

test('#1 (CT6 CT7 CT16): public call sheet JSON, HTML, and PDF expose only approved fields across merge, undo, conflict resolution, and archive restore', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const guest = await browser.newContext();
  const rep: Replica = { writer: 'qa6r3b-e2e-owner', clock: 0 };

  const PRIV_PHONE = '+1-555-E2E-PRIV-PHONE';
  const PRIV_EMAIL = 'e2e-priv@private.test';
  const PUB_PHONE = '+1-555-E2E-PUB-PHONE';
  const PUB_EMAIL = 'e2e-pub@public.test';
  const DIR_NOTES = 'E2E-SECRET-DIR-NOTES';
  const SHEET_PRIV_NOTES = 'E2E-SECRET-SHEET-NOTES';
  const RECIP1_PHONE = '+1-555-E2E-RECIP1';
  const RECIP2_PHONE = '+1-555-E2E-RECIP2';
  const UNAPPROVED_PHONE = '+1-555-E2E-UNAPPROVED';

  try {
    const schedule = createSchedule(owner.document, rep, 'E2E Schedule');
    const dayId = createShootDay(owner.document, rep, schedule, 'Day One', 'America/Los_Angeles', undefined, {
      date: '2026-10-12',
      generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(owner.document).days.find(d => d.id === dayId)!;
    const sheetId = createCallSheet(owner.document, rep, day);
    owner.document.getText(`pptext:${tupleKey(['callsheets', sheetId, 'privateNotes'])}`).insert(0, SHEET_PRIV_NOTES);
    owner.document.getText(`pptext:${tupleKey(['callsheets', sheetId, 'notices'])}`).insert(0, 'E2E-APPROVED-NOTICE');

    const personA = addContactRecord(
      owner.document,
      rep,
      'ctPeople',
      {
        displayName: 'Casey Private',
        workPhone: PRIV_PHONE,
        workEmail: PRIV_EMAIL,
        allowPublicPhone: false,
        allowPublicEmail: false,
      },
      undefined,
      '00000000-0000-4000-8000-000000000101',
    );
    owner.document.getText(contactText(personA)).insert(0, DIR_NOTES);

    const personB = addContactRecord(
      owner.document,
      rep,
      'ctPeople',
      {
        displayName: 'Casey Public',
        workPhone: PUB_PHONE,
        workEmail: PUB_EMAIL,
        allowPublicPhone: true,
        allowPublicEmail: true,
      },
      undefined,
      '00000000-0000-4000-8000-000000000102',
    );
    editContacts(owner.document, rep, [
      ['ctPeople', personA, 'workPhone', PRIV_PHONE],
      ['ctPeople', personA, 'workEmail', PRIV_EMAIL],
    ]);

    const recip1 = addSheetRow(owner.document, rep, sheetId, 'csRecipients', {
      displayName: 'Recipient Alpha',
      department: 'Camera',
      job: 'Operator',
      phone: RECIP1_PHONE,
      email: 'alpha@private.test',
      contactId: personA,
    });
    addSheetRow(owner.document, rep, sheetId, 'csRecipients', {
      displayName: 'Recipient Beta',
      department: 'Sound',
      job: 'Boom',
      phone: RECIP2_PHONE,
      email: 'beta@private.test',
      contactId: personB,
    });

    const approvedCard = addSheetRow(owner.document, rep, sheetId, 'csPublicContacts', {
      contactId: personB,
      label: 'Production Office',
      phone: PUB_PHONE,
      email: PUB_EMAIL,
      approved: false,
    });
    const regs = readCallSheetRegisters(owner.document).maps.get('csPublicContacts')!;
    editCallSheet(owner.document, rep, [
      ['csPublicContacts', approvedCard, 'approved', true],
      [
        'csPublicContacts',
        approvedCard,
        'approval',
        {
          label: 'Production Office',
          phone: PUB_PHONE,
          email: PUB_EMAIL,
          basis: publicContactBasis(regs, approvedCard),
        },
      ],
    ]);
    addSheetRow(owner.document, rep, sheetId, 'csPublicContacts', {
      contactId: personA,
      label: 'Unapproved Card',
      phone: UNAPPROVED_PHONE,
      email: PRIV_EMAIL,
      approved: false,
    });

    await expect
      .poll(async () => {
        const res = await page.request.get(`/api/projects/${projectId}/contacts/csv`);
        return res.ok() ? await res.text() : '';
      })
      .toContain('Casey Private');

    const archiveBeforeMerge = await (await page.request.get(`/api/projects/${projectId}/contacts/archive`)).json();

    const publishAndVerifyAllSurfaces = async (doc: Y.Doc, stage: string, takeShot = false) => {
      let releaseId = '';
      await expect
        .poll(
          async () => {
            const d = projectSchedule(doc).days.find(item => item.id === dayId)!;
            const s = projectCallSheets(doc).sheets.find(item => item.id === sheetId)!;
            const res = await page.request.post(`/api/projects/${projectId}/callsheets/${sheetId}/publish`, {
              data: {
                key: crypto.randomUUID(),
                draftHash: await draftDigest(s),
                dayHash: daySource(d).sourceHash,
                acknowledge: true,
              },
            });
            if (!res.ok()) return false;
            const data = (await res.json()) as { release: { id: string } };
            releaseId = data.release.id;
            return true;
          },
          { timeout: 15_000 },
        )
        .toBe(true);

      const grantRes = await page.request.post(`/api/projects/${projectId}/callsheets/releases/${releaseId}/grants`, {
        data: { recipientId: recip1 },
      });
      expect(grantRes.ok(), `${stage}: grant`).toBe(true);
      const { grant } = (await grantRes.json()) as { grant: { url: string } };
      const token = grant.url.split('/').at(-1)!;

      // 1. Public JSON
      const jsonRes = await guest.request.get(`/api/public/callsheets/${token}/view`);
      expect(jsonRes.ok(), `${stage}: public JSON`).toBe(true);
      const jsonBody = await jsonRes.text();

      // 2. Public PDF
      const pdfRes = await guest.request.get(`/api/public/callsheets/${token}/pdf`);
      expect(pdfRes.ok(), `${stage}: public PDF`).toBe(true);
      const pdfBody = extractPdfText(await pdfRes.body());

      // 3. Public HTML page rendered in unauthenticated guest browser
      const guestPage = await guest.newPage();
      const pageErrors: string[] = [];
      guestPage.on('pageerror', err => pageErrors.push(err.message));
      await guestPage.goto(grant.url);
      await expect(guestPage.getByText('Production Office')).toBeVisible();
      const htmlText = await guestPage.locator('body').innerText();
      const rawHtml = await guestPage.content();
      if (takeShot) {
        await guestPage.screenshot({ path: join(SHOT_DIR, '01-public-callsheet.png'), fullPage: true });
      }
      await guestPage.close();
      expect(pageErrors, `${stage}: guest pageerrors`).toEqual([]);

      for (const [surface, content] of [
        ['json', jsonBody],
        ['pdf', pdfBody],
        ['html-text', htmlText],
        ['html-source', rawHtml],
      ] as const) {
        expect(content, `${stage} ${surface}: PRIV_PHONE`).not.toContain(PRIV_PHONE);
        expect(content, `${stage} ${surface}: PRIV_EMAIL`).not.toContain(PRIV_EMAIL);
        expect(content, `${stage} ${surface}: DIR_NOTES`).not.toContain(DIR_NOTES);
        expect(content, `${stage} ${surface}: SHEET_PRIV_NOTES`).not.toContain(SHEET_PRIV_NOTES);
        expect(content, `${stage} ${surface}: RECIP1_PHONE`).not.toContain(RECIP1_PHONE);
        expect(content, `${stage} ${surface}: RECIP2_PHONE`).not.toContain(RECIP2_PHONE);
        expect(content, `${stage} ${surface}: UNAPPROVED_PHONE`).not.toContain(UNAPPROVED_PHONE);
        expect(content, `${stage} ${surface}: other recipient`).not.toContain('Recipient Beta');
        expect(content, `${stage} ${surface}: approved public phone`).toContain(PUB_PHONE);
        expect(content, `${stage} ${surface}: approved public email`).toContain(PUB_EMAIL);
        expect(content, `${stage} ${surface}: own recipient name`).toContain('Recipient Alpha');
      }
    };

    // Stage 1: Initial
    await publishAndVerifyAllSurfaces(owner.document, 'initial', true);

    // Stage 2: Merge via Contacts UI (resets permissions on unapproved winning phone/email)
    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: /Casey Private/ }).click();
    await contactsView(page).getByRole('button', { name: 'Merge duplicate', exact: true }).click();
    const mergeDlg = dialog(page, 'Merge duplicate contacts');
    await mergeDlg.getByRole('combobox', { name: 'Duplicate person', exact: true }).selectOption({ index: 1 });
    await expect(mergeDlg).toContainText('Public phone permission will reset');
    await mergeDlg.getByRole('button', { name: 'Merge people', exact: true }).click();
    await expect(mergeDlg).toHaveCount(0);
    await expect.poll(() => projectContacts(owner.document).people.length).toBe(1);
    await publishAndVerifyAllSurfaces(owner.document, 'after-merge');

    // Stage 3: Undo merge via UI
    await contactsView(page).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => projectContacts(owner.document).people.length).toBe(2);
    await publishAndVerifyAllSurfaces(owner.document, 'after-merge-undo');

    // Stage 4: Conflict resolution via Keep/Use UI
    const fork = new Y.Doc();
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(owner.document));
    editContacts(owner.document, rep, [['ctPeople', personA, 'workPhone', '+1-555-CONF-ONE']]);
    editContacts(fork, { writer: 'qa6r3b-peer', clock: 5 }, [['ctPeople', personA, 'workPhone', '+1-555-CONF-TWO']]);
    Y.applyUpdate(owner.document, Y.encodeStateAsUpdate(fork));
    fork.destroy();
    await contactsView(page).getByRole('button', { name: /Casey Private/ }).click();
    const useBtn = contactsView(page).getByRole('button', { name: /Use work phone: \+1-555-CONF-TWO/ });
    await expect(useBtn).toBeVisible();
    await useBtn.click();
    await expect(useBtn).toHaveCount(0);
    await publishAndVerifyAllSurfaces(owner.document, 'after-conflict-resolution');

    // Stage 5: Contacts archive restore -> reconnect on new generation and verify JSON/HTML/PDF stay clean
    const restoreRes = await page.request.post(`/api/projects/${projectId}/contacts/archive`, {
      data: archiveBeforeMerge,
    });
    expect(restoreRes.ok()).toBe(true);
    await expect(contactsView(page)).toContainText('Casey Public', { timeout: 15_000 });
    const afterRestore = await connect(page, projectId);
    try {
      await publishAndVerifyAllSurfaces(afterRestore.document, 'after-archive-restore');
    } finally {
      afterRestore.close();
    }
  } finally {
    owner.close();
    await guest.close();
  }
});

test('#2 (CT8): Keep/Use conflict actions, merge, and archive restore are unavailable to viewers in UI, HTTP, and raw sync', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const owner = await connect(page, projectId);
  const viewerEmail = `viewer-${crypto.randomUUID()}@example.test`;
  const viewer = await newUserContext(browser, 'Viewer User', viewerEmail);
  const rep: Replica = { writer: 'qa6r3b-owner', clock: 0 };

  try {
    expect(
      await page.request.post(`/api/projects/${projectId}/members`, {
        data: { email: viewerEmail, role: 'viewer' },
      }),
    ).toBeOK();

    const p1 = addContactRecord(owner.document, rep, 'ctPeople', {
      displayName: 'Conflict Person',
      workPhone: '+1-555-INITIAL',
    });
    const p2 = addContactRecord(owner.document, rep, 'ctPeople', {
      displayName: 'Duplicate Person',
      workPhone: '+1-555-DUP',
    });
    const fork = new Y.Doc();
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(owner.document));
    editContacts(owner.document, rep, [['ctPeople', p1, 'workPhone', '+1-555-HEAD-A']]);
    editContacts(fork, { writer: 'qa6r3b-other', clock: 5 }, [['ctPeople', p1, 'workPhone', '+1-555-HEAD-B']]);
    Y.applyUpdate(owner.document, Y.encodeStateAsUpdate(fork));
    fork.destroy();

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: /Conflict Person/ }).click();
    await expect(contactsView(page).getByRole('button', { name: /Keep current work phone/ })).toBeVisible();
    await expect(contactsView(page).getByRole('button', { name: /Use work phone/ })).toBeVisible();
    await page.screenshot({ path: join(SHOT_DIR, '02-editor-conflicts.png') });

    await viewer.page.goto(`/p/${projectId}`);
    await command(viewer.page, 'Open Contacts');
    const vView = contactsView(viewer.page);
    await vView.getByRole('button', { name: /Conflict Person/ }).click();
    await expect(vView).toContainText('Conflicting work phone');
    await expect(vView.getByRole('button', { name: /Keep current/ })).toHaveCount(0);
    await expect(vView.getByRole('button', { name: /Use work phone/ })).toHaveCount(0);
    await expect(vView.getByRole('button', { name: 'Merge duplicate', exact: true })).toHaveCount(0);
    await expect(vView.getByRole('button', { name: 'New person', exact: true })).toHaveCount(0);
    await expect(vView.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0);
    await expect(vView.getByText('Restore Contacts from archive')).toHaveCount(0);
    await viewer.page.screenshot({ path: join(SHOT_DIR, '03-viewer-conflicts-readonly.png') });

    const archive = await (await viewer.page.request.get(`/api/projects/${projectId}/contacts/archive`)).json();
    const restoreAttempt = await viewer.page.request.post(`/api/projects/${projectId}/contacts/archive`, {
      data: archive,
    });
    expect(restoreAttempt.status()).toBe(403);

    const viewerSync = await connect(viewer.page, projectId);
    try {
      const attackerRep: Replica = { writer: 'viewer-attacker', clock: 99 };
      editContacts(viewerSync.document, attackerRep, [['ctPeople', p1, 'workPhone', '+1-555-VIEWER-HACK']]);
      mergeContacts(viewerSync.document, attackerRep, p1, p2);
      await page.waitForTimeout(1000);
      const ownerState = projectContacts(owner.document);
      expect(ownerState.people).toHaveLength(2);
      expect(ownerState.byPerson.get(p1)?.workPhone).not.toBe('+1-555-VIEWER-HACK');
      expect(ownerState.byPerson.get(p1)?.fields.get('workPhone')?.some(v => v.v === '+1-555-VIEWER-HACK')).toBe(false);
    } finally {
      viewerSync.close();
    }
  } finally {
    owner.close();
    await viewer.ctx.close();
  }
});

test('#7: two browser coordinators (one offline) converge when both resolve the same conflict differently', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const ownerSync = await connect(page, projectId);
  const peerEmail = `coord-${crypto.randomUUID()}@example.test`;
  const peer = await newUserContext(browser, 'Coordinator B', peerEmail);
  const rep: Replica = { writer: 'qa6r3b-seed', clock: 0 };

  try {
    expect(
      await page.request.post(`/api/projects/${projectId}/members`, {
        data: { email: peerEmail, role: 'editor' },
      }),
    ).toBeOK();

    const personId = addContactRecord(ownerSync.document, rep, 'ctPeople', {
      displayName: 'Sam Converge',
      workPhone: '+1-555-BASE',
    });
    const fork = new Y.Doc();
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(ownerSync.document));
    editContacts(ownerSync.document, rep, [['ctPeople', personId, 'workPhone', '+1-555-ALPHA']]);
    editContacts(fork, { writer: 'qa6r3b-fork', clock: 5 }, [['ctPeople', personId, 'workPhone', '+1-555-BETA']]);
    Y.applyUpdate(ownerSync.document, Y.encodeStateAsUpdate(fork));
    fork.destroy();

    await command(page, 'Open Contacts');
    await contactsView(page).getByRole('button', { name: /Sam Converge/ }).click();
    await expect(contactsView(page)).toContainText('Conflicting work phone');

    await peer.page.goto(`/p/${projectId}`);
    await command(peer.page, 'Open Contacts');
    await contactsView(peer.page).getByRole('button', { name: /Sam Converge/ }).click();
    await expect(contactsView(peer.page)).toContainText('Conflicting work phone');

    await page.context().setOffline(true);
    const btnA = contactsView(page).getByRole('button', { name: /work phone: \+1-555-ALPHA/ });
    await expect(btnA).toBeVisible();
    await btnA.click();
    await expect(contactsView(page).getByRole('textbox', { name: /^Work phone/ })).toHaveValue('+1-555-ALPHA');

    const btnB = contactsView(peer.page).getByRole('button', { name: /work phone: \+1-555-BETA/ });
    await expect(btnB).toBeVisible();
    await btnB.click();
    await expect(contactsView(peer.page).getByRole('textbox', { name: /^Work phone/ })).toHaveValue('+1-555-BETA');

    await page.context().setOffline(false);
    const phoneA = contactsView(page).getByRole('textbox', { name: /^Work phone/ });
    const phoneB = contactsView(peer.page).getByRole('textbox', { name: /^Work phone/ });

    await expect
      .poll(
        async () => {
          const va = await phoneA.inputValue();
          const vb = await phoneB.inputValue();
          const ca = await contactsView(page).getByText('Conflicting work phone').first().isVisible();
          const cb = await contactsView(peer.page).getByText('Conflicting work phone').first().isVisible();
          return va === vb && (va === '+1-555-ALPHA' || va === '+1-555-BETA') && ca && cb;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    await contactsView(peer.page).getByRole('button', { name: /work phone: \+1-555-BETA/ }).click();
    await expect(phoneA).toHaveValue('+1-555-BETA', { timeout: 15_000 });
    await expect(phoneB).toHaveValue('+1-555-BETA');
    await expect(contactsView(page).getByText('Conflicting work phone')).toHaveCount(0);
    await expect(contactsView(peer.page).getByText('Conflicting work phone')).toHaveCount(0);
  } finally {
    await page.context().setOffline(false).catch(() => {});
    ownerSync.close();
    await peer.ctx.close();
  }
});

test('#4 & #6 (CT10): access loss & project switch clear directory in browser and malformed live data never crashes Contacts/conflict UI', async ({
  page,
  browser,
}) => {
  const { projectId } = await shotProject(page);
  const ownerSync = await connect(page, projectId);
  const memberEmail = `member-${crypto.randomUUID()}@example.test`;
  const member = await newUserContext(browser, 'Member User', memberEmail);
  const rep: Replica = { writer: 'qa6r3b-owner', clock: 0 };

  try {
    expect(
      await page.request.post(`/api/projects/${projectId}/members`, {
        data: { email: memberEmail, role: 'viewer' },
      }),
    ).toBeOK();

    const projBRes = await member.page.request.post('/api/projects', { data: { name: 'QA6R3B Project B' } });
    expect(projBRes.ok()).toBe(true);
    const { project: projB } = (await projBRes.json()) as { project: { id: string } };

    const p1 = addContactRecord(ownerSync.document, rep, 'ctPeople', {
      displayName: 'SENTINEL-PROJA-CONTACT',
      workPhone: '+1-555-SAFE',
    });
    const fork = new Y.Doc();
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(ownerSync.document));
    editContacts(ownerSync.document, rep, [['ctPeople', p1, 'workPhone', '<img src=x onerror=alert(1)>']]);
    editContacts(fork, { writer: 'qa6r3b-bad', clock: 5 }, [['ctPeople', p1, 'workPhone', 'javascript:alert(2)']]);
    Y.applyUpdate(ownerSync.document, Y.encodeStateAsUpdate(fork));
    fork.destroy();

    ownerSync.document.getMap('characters').set('broken', null);
    ownerSync.document.getMap('ctPersonForwards').set(
      tupleKey([
        '00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000202',
        '00000000-0000-4000-8000-000000000203',
      ]),
      { v: true, t: 1, writer: 'qa6r3b-owner' },
    );
    ownerSync.document.getMap('ctPersonForwards').set(
      tupleKey([
        '00000000-0000-4000-8000-000000000202',
        '00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000204',
      ]),
      { v: true, t: 1, writer: 'qa6r3b-owner' },
    );

    const pageErrors: string[] = [];
    member.page.on('pageerror', err => pageErrors.push(err.message));

    await member.page.goto(`/p/${projectId}`);
    await command(member.page, 'Open Contacts');
    const vView = contactsView(member.page);
    await expect(vView).toContainText('SENTINEL-PROJA-CONTACT');
    await vView.getByRole('button', { name: /SENTINEL-PROJA-CONTACT/ }).click();
    await expect(vView).toContainText('Conflicting work phone');
    await member.page.screenshot({ path: join(SHOT_DIR, '04-malformed-and-hostile-conflict.png') });
    expect(pageErrors).toEqual([]);

    await member.page.goto(`/p/${projB.id}`);
    await command(member.page, 'Open Contacts');
    await expect(member.page.locator('body')).not.toContainText('SENTINEL-PROJA-CONTACT');

    await member.page.goto(`/p/${projectId}`);
    await expect(contactsView(member.page)).toContainText('SENTINEL-PROJA-CONTACT', { timeout: 10_000 });
    const membersRes = (await (await page.request.get(`/api/projects/${projectId}/members`)).json()) as {
      members: { id: string; email: string }[];
    };
    const memberId = membersRes.members.find(m => m.email === memberEmail)!.id;
    expect(await page.request.delete(`/api/projects/${projectId}/members/${memberId}`)).toBeOK();

    await expect(member.page.locator('body')).not.toContainText('SENTINEL-PROJA-CONTACT', { timeout: 15_000 });
    await member.page.screenshot({ path: join(SHOT_DIR, '05-after-access-revoked.png') });
    expect(pageErrors).toEqual([]);
  } finally {
    ownerSync.close();
    await member.ctx.close();
  }
});
