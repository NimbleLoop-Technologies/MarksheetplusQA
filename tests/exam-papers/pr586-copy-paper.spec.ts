/**
 * PR 586 — "fix the copy paper button to open the drawer".
 *
 * AC4.1 Copy paper opens the create drawer (titled "Copy exam paper", the source's details, "<title> Copy") from every entry path:
 *       the papers list row menu, the builder's Copy paper button, and a fresh load / reload of /exams/papers/new?copyFrom=…&term=….
 * AC4.2 (Jamie) the copy is independent: changing the copy leaves the original alone, and the other way round.
 * Classes: Play Group (grade K) and 9th (grade 9); a Term 2 paper; a finalized source.
 */
import { test, expect, type Page } from '@playwright/test';
import * as h from './paper-helpers';

test.describe.configure({ mode: 'serial' });

let t: h.Tenant;
let page: Page;
let pgSource: string;
let ninthSource: string;
const run = `${Date.now() % 100000}`;
const pgTitle = `QA586 Copy PG ${run}`;
const ninthTitle = `QA586 Copy 9th T2 ${run}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  t = await h.setupTenant('pr586copy');
  pgSource = await h.createPaperApi(t, { title: pgTitle, cls: t.playGroup, totalMarks: 10, code: 'PG-C1' });
  const pgPart = await h.addPartApi(t, pgSource, 'Part A', 10);
  await h.addQuestionApi(t, pgSource, pgPart, 'QA586 PG source question one', 6);
  await h.addQuestionApi(t, pgSource, pgPart, 'QA586 PG source question two', 4);
  ninthSource = await h.createPaperApi(t, { title: ninthTitle, cls: t.ninth, termIndex: 1, totalMarks: 8, examDate: '2027-02-10T00:00:00' });
  const ninthPart = await h.addPartApi(t, ninthSource, 'Section B', 8);
  await h.addQuestionApi(t, ninthSource, ninthPart, 'QA586 9th source question', 8);
  page = await h.ownerPage(browser, t);
});

test.afterAll(async () => {
  h.saveEvidence('copy-paper-errors.json', h.errorsOf(page));
  await page?.context().close();
});

const copyForm = () => page.locator('form#create-exam-paper-form');
const card = (text: string) => page.locator('main p').filter({ hasText: text }).first();

/** The copy drawer is open and usable: title, info alert, prefilled "<source> Copy", save button reads Copy paper. */
async function expectCopyDrawer(sourceTitle: string, classLabel: RegExp, evidence: string) {
  await expect(copyForm().locator('#paper-title')).toBeVisible({ timeout: 30_000 });
  await expect(copyForm().locator('#paper-title')).toHaveValue(`${sourceTitle} Copy`, { timeout: 15_000 });
  await expect(page.getByText('Copy exam paper').first()).toBeVisible();
  await expect(page.locator('[data-copy-alert]')).toBeVisible();
  await expect(copyForm().locator('#paper-class option:checked')).toHaveText(classLabel);
  await expect(page.locator('[data-action="save-paper"]:visible')).toHaveText(/Copy paper/i);
  await page.waitForTimeout(700); // the slide-in, so the screenshot shows the whole drawer
  await h.shot(page, evidence);
}

async function saveCopy(sourceId: string): Promise<string> {
  await page.locator('[data-action="save-paper"]:visible').click();
  await page.waitForURL((u) => /\/exams\/papers\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(sourceId) && !u.pathname.endsWith('/new'), { timeout: 45_000 });
  return new URL(page.url()).pathname.split('/').pop()!;
}

test('AC4.1 list row menu Copy paper opens the drawer (Play Group); the copy keeps every part and question @critical', async () => {
  await page.goto('/exams/papers');
  const copy = await h.rowMenuAction(page, pgSource, 'copy-paper');
  await copy.click();
  await expect(page).toHaveURL(new RegExp(`/exams/papers/new\\?copyFrom=${pgSource}`));
  await expectCopyDrawer(pgTitle, /play group/i, 'ac4-1-list-row-copy-drawer-playgroup');
  const copyId = await saveCopy(pgSource);
  await expect(card('QA586 PG source question one')).toBeVisible({ timeout: 60_000 });
  await expect(card('QA586 PG source question two')).toBeVisible();
  const [src, cp] = [await h.getPaperApi(t, pgSource), await h.getPaperApi(t, copyId)];
  h.saveEvidence('ac4-1-list-copy.json', { src: { id: src.id, title: src.title }, copy: { id: cp.id, title: cp.title, status: cp.status } });
  expect([cp.title, cp.status, cp.classId, cp.paperCode]).toEqual([`${pgTitle} Copy`, 'Draft', t.playGroup.id, 'PG-C1']);
  expect(h.questionsOf(cp).map((q) => [q.text, q.marks])).toEqual(h.questionsOf(src).map((q) => [q.text, q.marks]));
  await h.expectNoServerErrors(page, 'list copy');
});

test('AC4.1 builder Copy paper opens the drawer on the paper\'s own term (9th, Term 2); Cancel returns to the list without reopening', async () => {
  await h.openBuilder(page, ninthSource);
  await page.locator('[data-action="copy-paper"]:visible').first().click();
  await expect(page).toHaveURL(new RegExp(`/exams/papers/new\\?copyFrom=${ninthSource}&term=${t.terms[1].id}`));
  await expectCopyDrawer(ninthTitle, /9th/i, 'ac4-1-builder-copy-drawer-9th');
  await expect(copyForm().locator('#paper-term option:checked')).toHaveText(/Term 2/i);
  // Cancel (clean): the list's own address, and a reload does not reopen the drawer.
  await page.locator('#create-paper-cancel').click();
  await expect(copyForm().locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/\/new/);
  await page.reload();
  await page.waitForTimeout(2500);
  await expect(copyForm().locator('#paper-title')).toBeHidden();
  await h.shot(page, 'ac4-1-builder-copy-cancel-list');

  // Builder button again, through to a saved copy.
  await h.openBuilder(page, ninthSource);
  await page.locator('[data-action="copy-paper"]:visible').first().click();
  await expectCopyDrawer(ninthTitle, /9th/i, 'ac4-1-builder-copy-drawer-9th-second');
  const copyId = await saveCopy(ninthSource);
  await expect(card('QA586 9th source question')).toBeVisible({ timeout: 60_000 });
  const cp = await h.getPaperApi(t, copyId);
  expect([cp.termId, cp.classId, String(cp.examDate).slice(0, 10)]).toEqual([t.terms[1].id, t.ninth.id, '2027-02-10']);
  await h.expectNoServerErrors(page, 'builder copy');
});

test('AC4.1 a fresh load and a reload of /exams/papers/new?copyFrom=… open the copy drawer (both classes)', async () => {
  for (const [id, title, cls, termId, tag] of [
    [pgSource, pgTitle, /play group/i, t.terms[0].id, 'playgroup'],
    [ninthSource, ninthTitle, /9th/i, t.terms[1].id, '9th'],
  ] as const) {
    await page.goto('/exams');
    await page.goto(`/exams/papers/new?copyFrom=${id}&term=${termId}`);
    await expectCopyDrawer(title, cls, `ac4-1-deeplink-copy-drawer-${tag}`);
    await page.reload();
    await expectCopyDrawer(title, cls, `ac4-1-reload-copy-drawer-${tag}`);
  }
  await h.expectNoServerErrors(page, 'copy deep link');
});

test('AC4.2 the copy is independent of the original: edits to either side stay on that side (Play Group copied to 9th)', async () => {
  await page.goto('/exams/papers');
  await (await h.rowMenuAction(page, pgSource, 'copy-paper')).click();
  await expectCopyDrawer(pgTitle, /play group/i, 'ac4-2-copy-drawer');
  // The copy goes to 9th / Maths with its own title.
  const copyTitle = `QA586 Independent copy ${run}`;
  await h.fillDetails(copyForm(), page, { title: copyTitle, cls: /9th/i, subject: /maths/i });
  const copyId = await saveCopy(pgSource);
  await expect(card('QA586 PG source question one')).toBeVisible({ timeout: 60_000 });
  const srcBefore = await h.getPaperApi(t, pgSource);

  // Change the copy: question text + marks, a new question, details.
  await h.openExistingQuestion(page, t, copyId, 'QA586 PG source question one');
  await h.questionEditor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' EDITED IN COPY');
  await page.locator('#question-marks').fill('5');
  await h.saveQuestion(page);
  await h.addQuestionUi(page, 'QA586 copy-only question', 1);
  const d = await h.backToDetails(page);
  await h.fillDetails(d, page, { title: `${copyTitle} v2`, totalMarks: 10 });
  await h.editDrawer(page).locator('[data-action="save-paper"]').click();
  await expect(page.getByText('Paper details updated').first()).toBeVisible({ timeout: 15_000 });

  const [srcAfterCopyEdit, cp] = [await h.getPaperApi(t, pgSource), await h.getPaperApi(t, copyId)];
  h.saveEvidence('ac4-2-after-copy-edit.json', { src: srcAfterCopyEdit, copy: cp });
  expect([cp.title, cp.classId]).toEqual([`${copyTitle} v2`, t.ninth.id]);
  expect(h.questionsOf(cp).map((q) => [q.text, q.marks])).toEqual([
    ['QA586 PG source question one EDITED IN COPY', 5], ['QA586 PG source question two', 4], ['QA586 copy-only question', 1],
  ]);
  expect([srcAfterCopyEdit.title, srcAfterCopyEdit.classId, srcAfterCopyEdit.totalMarks]).toEqual([pgTitle, t.playGroup.id, 10]);
  expect(h.questionsOf(srcAfterCopyEdit)).toEqual(h.questionsOf(srcBefore));
  // The copy's questions are new revisions, not the source's.
  const ids = (p: any) => p.parts.flatMap((x: any) => x.questions.map((q: any) => q.questionRevisionId));
  expect(ids(cp).filter((x: string) => ids(srcAfterCopyEdit).includes(x))).toEqual([]);

  // Change the original: its question text; the copy keeps its own.
  await h.openBuilder(page, pgSource);
  await h.openExistingQuestion(page, t, pgSource, 'QA586 PG source question two');
  await h.questionEditor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' EDITED IN ORIGINAL');
  await h.saveQuestion(page);
  const [src2, cp2] = [await h.getPaperApi(t, pgSource), await h.getPaperApi(t, copyId)];
  h.saveEvidence('ac4-2-after-original-edit.json', { src: h.questionsOf(src2), copy: h.questionsOf(cp2) });
  expect(h.questionsOf(src2).map((q) => q.text)).toEqual(['QA586 PG source question one', 'QA586 PG source question two EDITED IN ORIGINAL']);
  expect(h.questionsOf(cp2).map((q) => q.text)).toEqual(['QA586 PG source question one EDITED IN COPY', 'QA586 PG source question two', 'QA586 copy-only question']);

  // UI check of both builders.
  await h.openBuilder(page, copyId);
  await expect(card('QA586 PG source question two')).not.toContainText('EDITED IN ORIGINAL');
  await h.shot(page, 'ac4-2-copy-builder-after-edits', true);
  await h.openBuilder(page, pgSource);
  await expect(card('QA586 PG source question one')).not.toContainText('EDITED IN COPY');
  await expect(page.getByText('QA586 copy-only question')).toHaveCount(0);
  await h.shot(page, 'ac4-2-original-builder-after-edits', true);
  await h.expectNoServerErrors(page, 'copy independence');
});

test('AC4.1 AC1.1 copying a finalized paper opens the drawer; the copy is a draft whose Part 1 is editable', async () => {
  const finalTitle = `QA586 Final source ${run}`;
  const finalId = await h.createPaperApi(t, { title: finalTitle, cls: t.playGroup, totalMarks: 3 });
  const part = await h.addPartApi(t, finalId, 'Part A', 3);
  await h.addQuestionApi(t, finalId, part, 'QA586 finalized source question', 3);
  await h.ok(await t.owner.api.post(`exam-papers/${finalId}/finalize`), 'finalize');

  await h.openBuilder(page, finalId);
  await page.locator('[data-action="copy-paper"]:visible').first().click();
  await expectCopyDrawer(finalTitle, /play group/i, 'ac4-1-finalized-source-copy-drawer');
  const copyId = await saveCopy(finalId);
  await expect(card('QA586 finalized source question')).toBeVisible({ timeout: 60_000 });
  await expect(h.detailsStep(page)).toBeVisible();
  const d = await h.backToDetails(page);
  await expect(d.locator('#paper-title')).toHaveValue(`${finalTitle} Copy`);
  await h.shot(page, 'ac1-1-copy-of-finalized-details-drawer');
  await h.editDrawer(page).locator('#create-paper-cancel').click();
  expect((await h.getPaperApi(t, copyId)).status).toBe('Draft');
  expect((await h.getPaperApi(t, finalId)).status).not.toBe('Draft');
  await h.expectNoServerErrors(page, 'copy of finalized');
});
