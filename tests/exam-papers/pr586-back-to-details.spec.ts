/**
 * PR 586 / ClickUp z94x8e8que — navigate back to Part 1 (paper details) from Part 2 (parts and questions).
 *
 * AC1.1 back to Part 1 from Part 2 on every entry path: a newly created paper, a reopened draft, a copied draft, after adding parts/questions.
 * AC1.2 exam details (name, date, others) are editable, then back to Part 2.
 * AC1.3 (Jamie) every Part 2 question and its marks are kept.
 * AC1.4 (Jamie) the changed details appear in preview and print/PDF.
 * Play Group (grade K) and 9th (grade 9). A finalized paper is read-only by design (no details link) — recorded, not a failure.
 *
 * Product hooks: the builder's "Paper details" step links to ?view=details, which opens #edit-exam-paper-drawer ("Edit paper details",
 * "Save changes", PUT exam-papers/{id}, toast "Paper details updated").
 */
import { test, expect, type Page } from '@playwright/test';
import * as h from './paper-helpers';

test.describe.configure({ mode: 'serial' });

let t: h.Tenant;
let page: Page;
const run = `${Date.now() % 100000}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  t = await h.setupTenant('pr586back');
  page = await h.ownerPage(browser, t);
});

test.afterAll(async () => {
  h.saveEvidence('back-to-details-errors.json', h.errorsOf(page));
  await page?.context().close();
});

/** A question card on Part 2 (the closed editor keeps its last text, so plain getByText is ambiguous). */
const card = (text: string) => page.locator('main p').filter({ hasText: text }).first();

async function expectDrawerPrefilled(title: string) {
  const drawer = h.editDrawer(page);
  await expect(drawer.getByRole('heading', { name: 'Edit paper details' }).or(drawer.getByText('Edit paper details')).first()).toBeVisible();
  await expect(drawer.locator('#paper-title')).toHaveValue(title);
  await expect(drawer.locator('[data-action="save-paper"]')).toHaveText(/Save changes/);
}

async function saveDetails() {
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && /\/exam-papers\/[0-9a-f-]{36}$/.test(new URL(r.url()).pathname), { timeout: 30_000 });
  await h.editDrawer(page).locator('[data-action="save-paper"]').click();
  const res = await put;
  expect(res.status(), 'PUT exam-papers/{id}').toBe(204);
  await expect(page.getByText('Paper details updated').first()).toBeVisible({ timeout: 15_000 });
  await expect(h.editDrawer(page).locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/view=details/);
}

/** Part 2 cards in the builder: [{ seq, marks, text }]. */
async function builderQuestions(): Promise<string> {
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
}

test('AC1.1-AC1.4 new paper (Play Group): back to Part 1 before and after adding questions; details change, questions + marks kept, preview and PDF updated @critical', async ({ browser }) => {
  const title = `QA586 New PG ${run}`;
  const paperId = await h.createPaperUi(page, {
    title, term: /^Term 1$/i, cls: /play group/i, subject: /english/i, totalMarks: 20, duration: 60, examDate: '2026-12-14',
  });
  h.saveEvidence('ac1-new-paper-id.txt', paperId);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title, { timeout: 30_000 });

  // AC1.1 straight after create (no parts yet): the step is a link and opens Part 1 with the paper's own values.
  await expect(h.detailsStep(page)).toBeVisible();
  await h.backToDetails(page);
  await expectDrawerPrefilled(title);
  await expect(h.editDrawer(page).locator('#paper-class option:checked')).toHaveText(/play group/i);
  await h.shot(page, 'ac1-1-new-paper-details-drawer');
  await h.editDrawer(page).locator('#create-paper-cancel').click();
  await expect(h.editDrawer(page).locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/view=details/);

  // Part 2 content: a part and two questions through the editor.
  const partId = await h.addPartApi(t, paperId, 'Part A', 20);
  await h.openBuilder(page, paperId);
  await h.addQuestionUi(page, 'QA586 PG question one', 5);
  await h.addQuestionUi(page, 'QA586 PG question two', 3);
  const before = h.questionsOf(await h.getPaperApi(t, paperId));
  expect(before.map((q) => [q.text, q.marks])).toEqual([['QA586 PG question one', 5], ['QA586 PG question two', 3]]);
  void partId;

  // AC1.2: change name, code, date, term, marks and duration on Part 1 and save back to Part 2.
  const newTitle = `QA586 Renamed PG ${run}`;
  const drawer = await h.backToDetails(page);
  await expectDrawerPrefilled(title);
  await h.fillDetails(drawer, page, { title: newTitle, code: 'PG-586', term: /^Term 2$/i, totalMarks: 25, duration: 90, examDate: '2027-01-20' });
  await h.shot(page, 'ac1-2-new-paper-details-changed');
  await saveDetails();
  await h.shot(page, 'ac1-2-new-paper-after-save', true);

  // Back on Part 2 with the new heading and meta line.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(newTitle);
  const meta = await builderQuestions();
  expect(meta).toContain('20 Jan 2027');
  expect(meta).toMatch(/Term 2/i);

  // AC1.3: every question and its marks are kept (UI and API).
  await expect(card('QA586 PG question one')).toBeVisible();
  await expect(card('QA586 PG question two')).toBeVisible();
  const after = await h.getPaperApi(t, paperId);
  h.saveEvidence('ac1-3-new-paper-after.json', after);
  expect(h.questionsOf(after).map((q) => [q.text, q.marks])).toEqual(before.map((q) => [q.text, q.marks]));
  expect(after.parts.map((p: any) => [p.name, p.totalMarks])).toEqual([['Part A', 20]]);
  expect([after.title, after.paperCode, after.totalMarks, after.durationMinutes, after.termId, String(after.examDate).slice(0, 10)])
    .toEqual([newTitle, 'PG-586', 25, 90, t.terms[1].id, '2027-01-20']);

  // Browser Back after the save does not reopen the drawer (the ?view=details entry is replaced).
  await page.goBack();
  await page.waitForTimeout(1500);
  await expect(h.editDrawer(page).locator('#paper-title')).toBeHidden();

  // AC1.4: preview and the printed PDF show the new details.
  const main = await h.openPreview(page, paperId);
  const sheet = (await main.innerText()).replace(/\s+/g, ' ');
  await h.shot(page, 'ac1-4-new-paper-preview', true);
  expect(sheet).toContain(newTitle);
  expect(sheet).toContain('20 January 2027');
  expect(sheet).toMatch(/Term 2/i);
  expect(sheet).toMatch(/Total Marks: ?25/);
  const pdf = await h.printQuestionPaper(page, 'ac1-4-new-paper-print');
  await h.screenshotHtml(browser, pdf, 'ac1-4-new-paper-print-render');
  const pdfText = h.htmlText(pdf);
  expect(pdfText).toContain(String(newTitle).toLowerCase());
  expect(pdfText).toContain(String('20 January 2027').toLowerCase());
  expect(pdfText).toMatch(/Term 2/i);
  expect(pdfText).toContain(String('QA586 PG question one').toLowerCase());
  expect(pdfText).toContain(String('QA586 PG question two').toLowerCase());
  await h.expectNoServerErrors(page, 'new paper back-to-details');
});

test('AC1.1-AC1.4 reopened draft (9th): reopen from the list, back to Part 1, change class/subject/date; questions + marks kept; preview + PDF updated', async ({ browser }) => {
  const title = `QA586 Reopen 9th ${run}`;
  const paperId = await h.createPaperApi(t, { title, cls: t.ninth, totalMarks: 10, duration: 45, examDate: '2026-12-10T00:00:00' });
  const partId = await h.addPartApi(t, paperId, 'Section A', 10);
  await h.addQuestionApi(t, paperId, partId, 'QA586 9th question one', 4);
  await h.addQuestionApi(t, paperId, partId, 'QA586 9th question two', 6);
  const before = h.questionsOf(await h.getPaperApi(t, paperId));

  // Reopen: the list row's Open, then Part 2.
  await page.goto('/exams/papers');
  const open = await h.rowMenuAction(page, paperId, 'open-paper');
  await open.click();
  await expect(page).toHaveURL(new RegExp(`/exams/papers/${paperId}`));
  await expect(card('QA586 9th question one')).toBeVisible({ timeout: 60_000 });

  const drawer = await h.backToDetails(page);
  await expectDrawerPrefilled(title);
  await expect(drawer.locator('#paper-class option:checked')).toHaveText(/9th/i);
  await h.shot(page, 'ac1-1-reopened-9th-details-drawer');
  // Change exam name, date, class (9th -> Play Group) and subject (English -> Urdu).
  const newTitle = `QA586 Reopen moved to PG ${run}`;
  await h.fillDetails(drawer, page, { title: newTitle, cls: /play group/i, subject: /urdu/i, examDate: '2026-12-22' });
  await saveDetails();
  await h.shot(page, 'ac1-2-reopened-after-save', true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(newTitle);
  const meta = await builderQuestions();
  expect(meta).toMatch(/Play Group/i);
  expect(meta).toMatch(/Urdu/i);
  expect(meta).toContain('22 Dec 2026');

  const after = await h.getPaperApi(t, paperId);
  h.saveEvidence('ac1-3-reopened-after.json', after);
  expect(h.questionsOf(after).map((q) => [q.text, q.marks])).toEqual(before.map((q) => [q.text, q.marks]));
  expect([after.classId, after.subjectId]).toEqual([t.playGroup.id, expect.any(String)]);

  // Reload Part 2: still there.
  await page.reload();
  await expect(card('QA586 9th question two')).toBeVisible({ timeout: 60_000 });

  const main = await h.openPreview(page, paperId);
  const sheet = (await main.innerText()).replace(/\s+/g, ' ');
  await h.shot(page, 'ac1-4-reopened-preview', true);
  expect(sheet).toContain(newTitle);
  expect(sheet).toMatch(/Play Group/i);
  expect(sheet).toMatch(/Urdu/i);
  expect(sheet).toContain('22 December 2026');
  const pdf = await h.printQuestionPaper(page, 'ac1-4-reopened-print');
  await h.screenshotHtml(browser, pdf, 'ac1-4-reopened-print-render');
  const pdfText = h.htmlText(pdf);
  expect(pdfText).toContain(String(newTitle).toLowerCase());
  expect(pdfText).toMatch(/Play Group/i);
  expect(pdfText).toContain(String('22 December 2026').toLowerCase());
  expect(pdfText).toContain(String('QA586 9th question one').toLowerCase());
  await h.expectNoServerErrors(page, 'reopened draft back-to-details');
});

test('AC1.1 copied draft: a copy (9th) is still a draft and its Part 1 is editable; the original keeps its details', async () => {
  const title = `QA586 Copy source ${run}`;
  const srcId = await h.createPaperApi(t, { title, cls: t.ninth, totalMarks: 10 });
  const partId = await h.addPartApi(t, srcId, 'Part A', 10);
  await h.addQuestionApi(t, srcId, partId, 'QA586 copy-source question', 10);

  await page.goto('/exams/papers');
  const copy = await h.rowMenuAction(page, srcId, 'copy-paper');
  await copy.click();
  const form = page.locator('form#create-exam-paper-form');
  await expect(form.locator('#paper-title')).toHaveValue(`${title} Copy`, { timeout: 30_000 });
  await page.locator('[data-action="save-paper"]:visible').click();
  await page.waitForURL((u) => /\/exams\/papers\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(srcId), { timeout: 45_000 });
  const copyId = new URL(page.url()).pathname.split('/').pop()!;
  await expect(card('QA586 copy-source question')).toBeVisible({ timeout: 60_000 });

  const drawer = await h.backToDetails(page);
  await expectDrawerPrefilled(`${title} Copy`);
  await h.shot(page, 'ac1-1-copied-draft-details-drawer');
  const newTitle = `QA586 Copy renamed ${run}`;
  await h.fillDetails(drawer, page, { title: newTitle, totalMarks: 12, examDate: '2026-12-18' });
  await saveDetails();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(newTitle);
  await expect(card('QA586 copy-source question')).toBeVisible();

  const [src, cp] = [await h.getPaperApi(t, srcId), await h.getPaperApi(t, copyId)];
  h.saveEvidence('ac1-1-copied-draft.json', { src, copy: cp });
  expect([cp.title, cp.totalMarks, cp.status]).toEqual([newTitle, 12, 'Draft']);
  expect([src.title, src.totalMarks]).toEqual([title, 10]);
  expect(h.questionsOf(cp).map((q) => [q.text, q.marks])).toEqual([['QA586 copy-source question', 10]]);

  // C1 retest on the copy: a fresh load and a reload of its ?view=details open the drawer and the page takes clicks.
  h.saveEvidence('c1-retest-copied-draft.json', await h.expectDetailsDeepLinkOpens(page, copyId, newTitle, 'copied-draft'));
  await h.expectNoServerErrors(page, 'copied draft back-to-details');
});

test('AC1.1 in-app Paper details; Cancel and dirty-discard leave the paper unchanged; blank title is refused', async () => {
  const title = `QA586 Cancel ${run}`;
  const paperId = await h.createPaperApi(t, { title, cls: t.playGroup, totalMarks: 10 });
  const partId = await h.addPartApi(t, paperId, 'Part A', 10);
  await h.addQuestionApi(t, paperId, partId, 'QA586 cancel question', 10);

  await h.openBuilder(page, paperId);
  const drawer = await h.backToDetails(page);
  await expect(drawer.locator('#paper-title')).toHaveValue(title);

  // Blank title: inline error, nothing saved.
  await drawer.locator('#paper-title').fill('');
  await drawer.locator('[data-action="save-paper"]').click();
  await expect(drawer.locator('#paper-title')).toBeVisible();
  await expect(drawer.getByText(/title/i).filter({ hasText: /enter|required|add/i }).first()).toBeVisible({ timeout: 10_000 });
  await h.shot(page, 'ac1-2-blank-title-refused');

  // Dirty Cancel asks first; Discard closes and nothing changed.
  await drawer.locator('#paper-title').fill(`${title} unsaved`);
  await drawer.locator('#create-paper-cancel').click();
  const confirm = page.getByRole('button', { name: 'Discard' });
  await expect(confirm).toBeVisible({ timeout: 10_000 });
  await h.shot(page, 'ac1-2-discard-confirm');
  await confirm.click();
  await expect(drawer.locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/view=details/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  expect((await h.getPaperApi(t, paperId)).title).toBe(title);
  await h.expectNoServerErrors(page, 'deep link / cancel');
});

test('Design note + C1: a finalized paper is read-only — no Paper details link, a fresh load / reload of ?view=details opens no drawer and the page still takes clicks, PUT answers 409 (not 500)', async () => {
  const title = `QA586 Final ${run}`;
  const paperId = await h.createPaperApi(t, { title, cls: t.ninth, totalMarks: 5 });
  const partId = await h.addPartApi(t, paperId, 'Part A', 5);
  await h.addQuestionApi(t, paperId, partId, 'QA586 finalized question', 5);
  await h.ok(await t.owner.api.post(`exam-papers/${paperId}/finalize`), 'finalize');

  const seen: Record<string, unknown> = {};
  // The app drops ?view=details from a finalized paper's address, so a refresh reloads the plain builder; the "second-load" round
  // pastes ?view=details again from a different page (the bookmark case) as well as reloading.
  for (const route of ['fresh-load', 'reload', 'second-load'] as const) {
    if (route === 'reload') await page.reload();
    else { await page.goto(route === 'fresh-load' ? '/exams' : '/exams/papers'); await page.goto(`/exams/papers/${paperId}?view=details`); }
    await expect(card('QA586 finalized question')).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(2500);
    seen[route] = { url: new URL(page.url()).pathname + new URL(page.url()).search, dialogs: await h.dialogState(page) };
    await expect(page, `finalized ${route}: ?view=details is dropped (read-only)`).not.toHaveURL(/view=details/);
    await expect(page.getByRole('link', { name: /Paper details/i })).toHaveCount(0);
    await expect(h.editDrawer(page).locator('#paper-title')).toBeHidden();
    // C1: read-only, yet never an invisible modal over the builder.
    await h.expectPageTakesClicks(page, page.locator('[data-action="copy-paper"]:visible').first(), `finalized ${route}`);
    await h.expectPageTakesClicks(page, page.locator('[data-action="preview"]:visible').first(), `finalized ${route}`);
    await h.shot(page, `c1-retest-finalized-${route}`, true);
  }
  h.saveEvidence('c1-retest-finalized.json', seen);
  await h.shot(page, 'ac1-design-finalized-no-details-link', true);

  const p = await h.getPaperApi(t, paperId);
  const put = await t.owner.api.put(`exam-papers/${paperId}`, {
    data: {
      title: 'changed', paperCode: null, sessionId: p.sessionId, termId: p.termId, classId: p.classId, subjectId: p.subjectId,
      examDate: null, durationMinutes: 60, totalMarks: 5, primaryLanguageCode: 'en', enabledLanguageCodesJson: '["en"]', instructionsJson: '[]',
    },
  });
  h.saveEvidence('ac1-design-finalized-put.txt', `PUT exam-papers/${paperId} -> ${put.status()} ${await put.text()}`);
  expect(put.status()).toBe(409);
  await h.expectNoServerErrors(page, 'finalized paper');
});

/** Diagnostics for a fresh load of ?view=details: is the edit dialog open, is it :modal, is the page usable. */
async function detailsDialogState() {
  return page.evaluate(() => {
    const d = document.getElementById('edit-exam-paper-drawer') as HTMLDialogElement | null;
    const btn = document.querySelector('[data-action="edit-part"]') as HTMLElement | null;
    const r = btn?.getBoundingClientRect();
    const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
    return {
      url: location.pathname + location.search,
      dialogOpen: !!d?.open, dialogIsModal: !!d?.matches(':modal'), dialogDisplay: d ? getComputedStyle(d).display : null,
      // Under a modal dialog the rest of the document is inert: the point lands on the button but it takes no click.
      editPartUnderPoint: !!(hit && btn && btn.contains(hit)), editPartInert: !!btn?.closest('[inert]') || (!!d?.matches(':modal') && !d?.contains(btn)),
    };
  });
}

test('C1 (z94x8efn8g) retest: a fresh load / refresh of the builder on ?view=details shows the Paper details drawer and leaves the page usable (Play Group and 9th) @critical', async () => {
  const seen: Record<string, unknown> = {};
  for (const [cls, tag] of [[t.ninth, '9th'], [t.playGroup, 'playgroup']] as const) {
    const title = `QA586 C1 deep link ${tag} ${run}`;
    const paperId = await h.createPaperApi(t, { title, cls, totalMarks: 10 });
    const partId = await h.addPartApi(t, paperId, 'Part A', 10);
    await h.addQuestionApi(t, paperId, partId, `QA586 C1 question ${tag}`, 10);

    // The cycle-1 repro: fresh load and reload, then the probe and a real click on Edit part once the drawer is closed.
    for (const route of ['deep-link', 'reload'] as const) {
      if (route === 'deep-link') { await page.goto('/exams'); await page.goto(`/exams/papers/${paperId}?view=details`); }
      else await page.reload();
      await expect(card(`QA586 C1 question ${tag}`)).toBeAttached({ timeout: 60_000 });
      await expect(h.editDrawer(page).locator('#paper-title'), `${tag} ${route}: details drawer shows`).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(700);
      const state = await detailsDialogState();
      await h.shot(page, `c1-retest-details-${tag}-${route}`);
      seen[`${tag}:${route}`] = state;
      expect(state.dialogOpen, `${tag} ${route}: edit-exam-paper-drawer open after a fresh load`).toBe(true);
      await expect(h.editDrawer(page).locator('#paper-title')).toHaveValue(title);
      if (route === 'deep-link') continue; // reload straight from the open drawer (still on ?view=details)
      await h.editDrawer(page).locator('#create-paper-cancel').click();
      await expect(h.editDrawer(page).locator('#paper-title')).toBeHidden({ timeout: 15_000 });
      await expect(page).not.toHaveURL(/view=details/);
      const closed = await detailsDialogState();
      await page.locator('[data-action="edit-part"]').first().click({ timeout: 5000 });
      await expect.poll(() => page.evaluate(() => !!(document.getElementById('exam-paper-part-drawer') as HTMLDialogElement | null)?.open), { timeout: 10_000 }).toBe(true);
      seen[`${tag}:afterCancel`] = { ...closed, partDrawerOpened: true };
      expect(closed.editPartInert, `${tag}: no invisible modal over the builder`).toBe(false);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.evaluate(() => !!(document.getElementById('exam-paper-part-drawer') as HTMLDialogElement | null)?.open), { timeout: 10_000 }).toBe(false);
    }
    // And the whole round again through the shared helper: click inside the drawer, Cancel, in-app reopen.
    seen[`${tag}:helper`] = await h.expectDetailsDeepLinkOpens(page, paperId, title, `draft-${tag}`);
  }
  h.saveEvidence('c1-retest-details-deeplink-state.json', seen);
  await h.expectNoServerErrors(page, 'C1 retest');
});
