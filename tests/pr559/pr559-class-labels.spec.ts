/**
 * PR 559 / ClickUp z94x8ebrbh — cycle 2 (head 92983036): C1 (CU-z94x8efp7q) class labels on EVERY family page.
 *
 * Fix under test: Core ClassLabelExtensions.NormalizeClassSectionLabel drops a grade that only repeats the class
 * ("Play Group-K (A)" -> "Play Group (A)", "9th-9 (A)" -> "9th (A)") and keeps an ordinal suffix lower-case
 * ("9Th" -> "9th"). It runs on read (LearnerSnapshotHelpers.ReadClassLabel, the invite preview, datesheet ClassName)
 * and on write (Student.ResolveClassSectionLabel -> learner snapshot / invite).
 *
 * Family surfaces that render a class label (grep of MarksheetPlus.FamilyApp / FamilyOnboarding at 92983036):
 *   Home /dashboard (GET /family/children)       Leave /leaves form card (GET /family/children)
 *   Fees /fees (GET /family/finance)             Fee statement /fees/child/{l}/{e} (GET /family/children/{l}/finance/{e})
 *   Exams /exams?child= header (GET /family/exams childFilters)
 *   Datesheet /exams/child/{c}/{e} (GET /family/exams/child/{c}/{e}; enrollment label, or the published sheet's ClassName)
 *   Purchase bill /purchases/bill/{s}/{b} (GET /family/purchases/bill/{s}/{b})
 *   Join with code /join (POST /family/link-invites/redeem preview)
 * No class label: /purchases list, /children/{id}/timeline, /family/management.
 *
 * Expected everywhere: "Play Group (A)" and "9th (A)" (or "9th-9 (A)"); never "Play Group-K" or "9Th".
 * Self-seeding: one throwaway owner (tag "labels") + Play Group (K) / 9th (9) + one parent. Run with --workers=1.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import * as L from '../../fixtures/leave';
import { callFamilyApi, waitUntilInviteProjected } from '../../fixtures/devenv';
import { createPricedItem, sale, openPosDay } from '../../fixtures/bookshop';
import { ok, createSchoolPolicy, waitForChallans, prints } from '../../fixtures/fees';
import { LoginPage } from '../../pages/LoginPage';
import { FamilyLeavesPage } from '../../pages/leaves/FamilyLeavesPage';

test.describe.configure({ mode: 'default' });

const PG_OK = /Play Group \(A\)/;
const NINTH_OK = /9th(-9)? \(A\)/;
const BAD_9TH = /9Th/; // case-sensitive: "9th" is right, "9Th" is the bug
const BAD_PG = /Play Group-K/i;
// A PUBLISHED datesheet carries the sheet's class name only (no section): "9th", not "9th (A)" (pre-existing design;
// the enrollment fallback, before publishing, carries "9th (A)"). Either way never "9Th" / "-9" / "-K".
const NINTH_SHEET = /^9th( \(A\))?$/;
const PG_SHEET = /^Play Group( \(A\))?$/;
const NINTH_ANY = /(^|\W)9th(\W|$)/;
const PG_ANY = /Play Group(?!-)/;

let w: L.LeaveSchool;
let pg: L.LinkedChild & { invitePreview: any };
let ni: L.LinkedChild & { invitePreview: any };
const setupNotes: Record<string, unknown> = {};
const fivexx: string[] = [];
const today = L.todayPkt();

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(L.EVIDENCE_DIR, `${name}.png`), fullPage: true });

async function familyGet(route: string): Promise<{ status: number; json: any; body: string }> {
  const res = await callFamilyApi(w.parent, 'GET', route);
  let json: any = null;
  try { json = JSON.parse(res.body); } catch { /* not json */ }
  return { status: res.status, json, body: res.body };
}

/** Every string value under a key that names a class (classLabel, className, classSectionLabel). */
function classValues(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => classValues(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (/^class(label|name|sectionlabel)$/i.test(k) && typeof v === 'string') out.push(v);
      else classValues(v, out);
    }
  }
  return out;
}

/** Lines of the page's main text that carry a class label. */
async function labelLines(page: Page): Promise<string[]> {
  const text = await page.locator('main').innerText();
  return text.split('\n').map((l) => l.trim()).filter((l) => /play group|9th/i.test(l));
}

async function familyPage(browser: Browser, route: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: L.FAMILY_URL, ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  await page.goto(route);
  await new LoginPage(page).signIn(w.parent.email, w.parent.password);
  // Let the OIDC callback land back in the family app before any page.goto (a goto mid-callback drops the session).
  await expect(page.getByRole('complementary', { name: 'Main navigation' }), 'signed in to the family app').toBeVisible({ timeout: 60_000 });
  await expect(page).not.toHaveURL(/signin|login|authorize|callback/i, { timeout: 30_000 });
  return page;
}

/** First working day at least `n` days ahead (still inside Term 1, which ends 31 Dec 2026). */
function workingDayAhead(n: number): string {
  let d = L.addDays(today, n);
  while (L.isSunday(d)) d = L.addDays(d, 1);
  return d;
}

async function defaultSubject(grade: string): Promise<string | undefined> {
  const res = await w.owner.api.get(`grades/${grade}/default-subjects`);
  if (res.status() !== 200) return undefined;
  const list = (await res.json()) as Array<{ name?: string; Name?: string }>;
  return list.map((s) => s.name ?? s.Name).find(Boolean);
}

test.beforeAll(async () => {
  test.setTimeout(12 * 60_000);
  w = await L.seedLeaveSchool('labels');
  pg = await L.linkedChild(w, w.playGroup, 'Pgtour');
  ni = await L.linkedChild(w, w.ninth, 'Nintour');

  // Datesheet: link first, then publish (the projection skips unclaimed children).
  try {
    const termId = w.term1Id;
    if (!termId) throw new Error('no term id on this seed');
    const pgSubject = await defaultSubject('K');
    const niSubject = await defaultSubject('9');
    const assignments = [
      ...(pgSubject ? [{ classId: w.playGroup.id, examDate: `${workingDayAhead(7)}T00:00:00Z`, subjectName: pgSubject }] : []),
      ...(niSubject ? [{ classId: w.ninth.id, examDate: `${workingDayAhead(8)}T00:00:00Z`, subjectName: niSubject }] : []),
    ];
    await ok(await w.owner.api.post('datesheet/init', { data: { termId } }), 'datesheet/init');
    const saved = await ok(await w.owner.api.post('datesheet/save-assignments', { data: { termId, assignments } }), 'datesheet/save-assignments');
    await ok(await w.owner.api.post(`datesheet/publish/${termId}`), 'datesheet/publish');
    setupNotes.datesheet = { assignments, failures: saved.failures ?? saved.Failures ?? [] };
  } catch (e) {
    setupNotes.datesheet = { blocked: String(e).slice(0, 400) };
  }

  // Bookshop: one cash bill per child, linked to the student, so the family Purchases bill exists.
  try {
    const item = await createPricedItem(w.owner, { name: `QA559 Notebook ${L.letters(4)}`, price: 300, cost: 100, stock: 20 });
    const day = await openPosDay(w.owner.api, 0);
    setupNotes.posDay = day.status();
    const bills = [];
    for (const c of [pg, ni]) bills.push((await sale(w.owner, [{ type: 'Item', itemId: item.id, quantity: 1 }], { studentId: c.studentId })).billNumber);
    setupNotes.bills = bills;
  } catch (e) {
    setupNotes.purchases = { blocked: String(e).slice(0, 400) };
  }
  // Fees: an issued challan, so the family fee statement (/fees/child/…) exists. School policy + the scheduler;
  // waitForChallans arms today's run on an off-day (fixtures/fees.ts armTodaysRun — logged DB SETUP on FeePolicies /
  // FeeChallanGenerationRuns for this throwaway tenant only).
  try {
    const policy = await createSchoolPolicy(w.owner, { tuition: 1000 });
    setupNotes.feePolicy = policy.status;
    const issued = await waitForChallans(w.owner.tenantId, 1);
    setupNotes.challans = issued.map((c) => ({ id: c.id, familyId: c.familyId, number: c.number, students: c.lineStudents.length }));
  } catch (e) {
    setupNotes.fees = { blocked: String(e).slice(0, 400) };
  }
  L.saveEvidence('C1-tour-setup.json', setupNotes);
});

test.afterEach(async ({}, info) => {
  const seen = fivexx.splice(0);
  if (seen.length) L.saveEvidence(`labels-5xx-${info.title.slice(0, 24).replace(/\W+/g, '-')}.json`, seen);
  expect(seen, 'HTTP 5xx seen by the browser').toEqual([]);
});

test('C1 (z94x8efp7q) family APIs: every class label for Play Group and 9th reads "Play Group (A)" / "9th (A)"', async () => {
  test.setTimeout(6 * 60_000);
  const probes: Record<string, { status: number; labels: string[]; note?: string }> = {};
  const probe = async (name: string, route: string) => {
    const r = await familyGet(route);
    probes[name] = { status: r.status, labels: r.json ? classValues(r.json) : [], ...(r.status !== 200 ? { note: r.body.slice(0, 200) } : {}) };
    return r;
  };

  await probe('GET /family/children', '/family/children');
  await probe('GET /family/finance', '/family/finance');
  // The fee statement exists once the issued challan is projected to the family plane.
  for (const [name, c] of [['Play Group', pg], ['9th', ni]] as const) {
    await expect(async () => {
      const r = await probe(`GET statement (${name})`, `/family/children/${c.learnerId}/finance/${c.enrollmentId}`);
      if (setupNotes.challans) expect(r.status, `statement for ${name}`).toBe(200);
    }).toPass({ timeout: 120_000, intervals: [5_000] });
  }
  // School plane: the printed challan's class label (GetPrintedChallanClassLabel -> Student.ResolveClassSectionLabel).
  const challanRows = (setupNotes.challans ?? []) as Array<{ familyId: string }>;
  for (const familyId of [...new Set(challanRows.map((c) => c.familyId))]) {
    const res = await prints(w.owner.api, familyId);
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    probes[`school print challan (family ${familyId.slice(0, 8)})`] = { status: res.status(), labels: json ? classValues(json) : [], ...(res.status() !== 200 ? { note: text.slice(0, 200) } : {}) };
  }
  // The datesheet projection lags the publish: poll until the published sheet (or the enrollment fallback) answers.
  const published = ((setupNotes.datesheet as any)?.assignments ?? []).map((a: any) => a.classId) as string[];
  for (const [name, c, classId] of [['Play Group', pg, w.playGroup.id], ['9th', ni, w.ninth.id]] as const) {
    await expect(async () => {
      const r = await probe(`GET datesheet (${name})`, `/family/exams/child/${c.learnerId}/${c.enrollmentId}`);
      expect(r.status).toBe(200);
      if (published.includes(classId)) expect(r.json?.isPublished ?? r.json?.IsPublished, `datesheet published for ${name}`).toBe(true);
    }).toPass({ timeout: 90_000, intervals: [3_000] });
  }
  await expect(async () => {
    const r = await probe('GET /family/exams', '/family/exams');
    expect(r.status).toBe(200);
  }).toPass({ timeout: 30_000, intervals: [3_000] });

  // Purchases (worker projection of the bookshop bill).
  if (setupNotes.bills) {
    let purchases: any[] = [];
    await expect(async () => {
      const r = await familyGet('/family/purchases');
      purchases = r.json?.purchases ?? r.json?.Purchases ?? [];
      expect(purchases.length, 'both bills projected to the family').toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 90_000, intervals: [3_000] });
    for (const p of purchases) {
      // By name: a worker restart re-seeds new children, so learner ids from this worker may not match older bills.
      const who = /^Pg/i.test(p.childName) ? 'Play Group' : '9th';
      await probe(`GET purchase bill (${who}) ${p.billNumber}`, `/family/purchases/bill/${encodeURIComponent(p.schoolTenantId)}/${encodeURIComponent(p.bookshopSaleId)}`);
    }
  }
  probes['redeem preview (Play Group)'] = { status: 200, labels: [pg.invitePreview?.classSectionLabel] };
  probes['redeem preview (9th)'] = { status: 200, labels: [ni.invitePreview?.classSectionLabel] };
  L.saveEvidence('C1-family-api-labels.json', probes);

  const all = Object.entries(probes).flatMap(([name, p]) => p.labels.map((label) => ({ name, label })));
  expect(all.filter((x) => BAD_PG.test(x.label) || BAD_9TH.test(x.label)), 'no API returns "Play Group-K" or "9Th"').toEqual([]);
  // Each endpoint that is about one child must carry that child's exact label.
  const exact = (name: string, re: RegExp) => expect(probes[name]?.labels ?? [], name).toEqual(expect.arrayContaining([expect.stringMatching(re)]));
  exact('GET /family/children', /^Play Group \(A\)$/);
  exact('GET /family/children', /^9th(-9)? \(A\)$/);
  exact('GET datesheet (Play Group)', PG_SHEET);
  exact('GET datesheet (9th)', NINTH_SHEET);
  exact('redeem preview (Play Group)', /^Play Group \(A\)$/);
  exact('redeem preview (9th)', /^9th(-9)? \(A\)$/);
  exact('GET /family/finance', /^Play Group \(A\)$/);
  exact('GET /family/finance', /^9th(-9)? \(A\)$/);
  for (const [name, p] of Object.entries(probes)) {
    if (name.startsWith('GET statement (Play Group)') && p.status === 200) exact(name, /^Play Group \(A\)$/);
    if (name.startsWith('GET statement (9th)') && p.status === 200) exact(name, /^9th(-9)? \(A\)$/);
    if (name.startsWith('GET purchase bill (Play Group)')) exact(name, /^Play Group \(A\)$/);
    if (name.startsWith('GET purchase bill (9th)')) exact(name, /^9th(-9)? \(A\)$/);
    if (name.startsWith('school print challan')) for (const l of p.labels) expect(l, name).toMatch(/^(Play Group \(A\)|9th(-9)? \(A\))$/);
  }
});

test('C1 (z94x8efp7q) family pages: Home, Leave, Fees, fee statements, Exams, datesheets and purchase bills show "Play Group (A)" / "9th (A)"', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const seen: Record<string, { route: string; lines: string[]; shot: string }> = {};
  const page = await familyPage(browser, '/dashboard');

  const visit = async (slug: string, route: string, mustShow: RegExp[], ready?: (p: Page) => Promise<void>) => {
    await page.goto(route);
    await expect(page.getByRole('complementary', { name: 'Main navigation' }), `${slug}: still signed in`).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('main')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('main [aria-busy=true]')).toHaveCount(0, { timeout: 30_000 }).catch(() => undefined);
    if (ready) await ready(page);
    // Wait for every expected label (the page loads its data after the shell paints).
    for (const re of mustShow) await expect(page.locator('main'), `${slug} shows ${re}`).toContainText(re, { timeout: 30_000 }).catch(() => undefined);
    const file = `C1-page-${slug}`;
    await shot(page, file);
    seen[slug] = { route, lines: await labelLines(page), shot: `${file}.png` };
  };

  await visit('home-dashboard', '/dashboard', [PG_OK, NINTH_OK]);
  await visit('fees', '/fees', [PG_OK, NINTH_OK]);
  await visit('fee-statement-play-group', `/fees/child/${pg.learnerId}/${pg.enrollmentId}`, [PG_OK]);
  await visit('fee-statement-9th', `/fees/child/${ni.learnerId}/${ni.enrollmentId}`, [NINTH_OK]);
  await visit('exams-all', '/exams', []);
  await visit('exams-child-play-group', `/exams?child=${pg.learnerId}`, [PG_OK]);
  await visit('exams-child-9th', `/exams?child=${ni.learnerId}`, [NINTH_ANY]);
  await visit('datesheet-play-group', `/exams/child/${pg.learnerId}/${pg.enrollmentId}`, [PG_ANY]);
  await visit('datesheet-9th', `/exams/child/${ni.learnerId}/${ni.enrollmentId}`, [NINTH_ANY]);
  await visit('purchases-list', '/purchases', []);
  if (setupNotes.bills) {
    const r = await familyGet('/family/purchases');
    for (const p of (r.json?.purchases ?? r.json?.Purchases ?? [])) {
      const who = /^Pg/i.test(p.childName) ? 'play-group' : '9th';
      await visit(`purchase-bill-${who}-${p.billNumber}`, `/purchases/bill/${encodeURIComponent(p.schoolTenantId)}/${encodeURIComponent(p.bookshopSaleId)}`, [who === '9th' ? NINTH_OK : PG_OK]);
    }
  }
  // Leave form school card, one child at a time.
  await page.goto('/leaves');
  const fl = new FamilyLeavesPage(page);
  await fl.expectLoaded();
  await fl.openForm();
  await fl.pickChild(pg.name);
  const pgCard = (await fl.schoolCards())[0];
  await shot(page, 'C1-page-leave-form-play-group');
  await fl.pickChild(ni.name);
  const niCard = (await fl.schoolCards())[0];
  await shot(page, 'C1-page-leave-form-9th');
  seen['leave-form-play-group'] = { route: '/leaves (Apply for leave)', lines: [pgCard], shot: 'C1-page-leave-form-play-group.png' };
  seen['leave-form-9th'] = { route: '/leaves (Apply for leave)', lines: [niCard], shot: 'C1-page-leave-form-9th.png' };
  L.saveEvidence('C1-family-page-labels.json', seen);

  // No page may show the old wording.
  for (const [slug, s] of Object.entries(seen)) {
    expect(s.lines.filter((l) => BAD_PG.test(l) || BAD_9TH.test(l)), `${slug}: no "Play Group-K" / "9Th"`).toEqual([]);
  }
  const has = (slug: string, re: RegExp) => expect(seen[slug].lines.join(' | '), `${slug} shows ${re}`).toMatch(re);
  has('home-dashboard', PG_OK); has('home-dashboard', NINTH_OK);
  has('fees', PG_OK); has('fees', NINTH_OK);
  // The statement exists only for children on an issued challan (a worker restart re-seeds new children after it).
  for (const [slug, c, re] of [['fee-statement-play-group', pg, PG_OK], ['fee-statement-9th', ni, NINTH_OK]] as const) {
    if ((await familyGet(`/family/children/${c.learnerId}/finance/${c.enrollmentId}`)).status === 200) has(slug, re);
    else test.info().annotations.push({ type: 'note', description: `${slug}: no issued statement for this child; label not asserted` });
  }
  // A child with a published sheet is labelled on its upcoming-exam card from the sheet's class name ("9th", no
  // section; the waived upcoming-exams card area). The C1 check is the wording: "9th", never "9Th" / "9th-9".
  has('exams-child-play-group', PG_OK); has('exams-child-9th', NINTH_ANY);
  has('datesheet-play-group', PG_ANY); has('datesheet-9th', NINTH_ANY);
  has('leave-form-play-group', PG_OK); has('leave-form-9th', NINTH_OK);
  for (const slug of Object.keys(seen).filter((s) => s.startsWith('purchase-bill-'))) has(slug, slug.startsWith('purchase-bill-9th') ? NINTH_OK : PG_OK);
});

test('C1 (z94x8efp7q) /join: the invite card names the class "Play Group (A)" / "9th (A)"', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  // Two more students with the parent's mobile; codes are redeemed on /join but not accepted ("Use a different code").
  const out: Record<string, unknown> = {};
  const page = await familyPage(browser, '/dashboard');
  for (const [slug, cls, re] of [['play-group', w.playGroup, /^Play Group \(A\)$/], ['9th', w.ninth, /^9th(-9)? \(A\)$/]] as const) {
    const name = `${slug === '9th' ? 'Ninjoin' : 'Pgjoin'} ${L.titleCase(L.letters(6))}`;
    const studentId = await L.quickAdd(w.owner, cls, name, w.parent.phone);
    const sent = await ok(await w.owner.api.post(`students/${studentId}/parent-family/invite`, { data: { sendWhatsApp: false } }), `invite ${studentId}`);
    try { await waitUntilInviteProjected(studentId, 60_000); } catch { await page.waitForTimeout(12_000); }
    await page.goto(`/join?code=${encodeURIComponent(sent.code)}`);
    const card = page.locator('[data-invite-card]');
    await expect(card).toBeVisible({ timeout: 60_000 });
    const classText = (await card.locator('dt', { hasText: /^Class$/ }).locator('xpath=following-sibling::dd[1]').innerText().catch(async () => {
      const t = await card.innerText();
      return /Class\s*\n?\s*(.+)/.exec(t)?.[1] ?? t;
    })).trim();
    await shot(page, `C1-page-join-${slug}`);
    out[slug] = { classText, card: (await card.innerText()).replace(/\s+/g, ' ') };
    expect(classText, `/join Class for ${slug}`).toMatch(re);
    await page.getByRole('button', { name: 'Use a different code' }).click();
  }
  L.saveEvidence('C1-join-labels.json', out);
});
