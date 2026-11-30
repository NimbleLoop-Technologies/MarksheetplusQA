/**
 * PR 559 / ClickUp z94x8ebrbh — Leave Management, parent side (cycle 1, head e0a626b8).
 *
 * AC1: a parent's submitted leave application appears as Pending on the school's Leaves page (/classrooms/leaves).
 * Story notes under AC1: the parent picks a child and that child's school(s) show in the form (preselected when one);
 * a child at two schools lets the parent choose, and the request lands on that school only.
 * Also: Play Group (grade K) and 9th (grade 9) class labels, date bounds (start ≥ today−7, ≤ today+60, span ≤ 30 days;
 * form and API agree), cycle-0 item 7 (60-day forward limit) and item 8 (overlap race closed on the school side),
 * cycle-0 item 5 (no Payments item on the family menu), parent isolation, and an HTTP 5xx watch.
 *
 * Self-seeding (local stack only): one throwaway owner + Play Group/9th classes + one parent per file, a second
 * owner for the two-schools case and a second parent for isolation. Run with --workers=1.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import * as L from '../../fixtures/leave';
import { createFamilyParent, callFamilyApi, type FreshParent } from '../../fixtures/devenv';
import { LoginPage } from '../../pages/LoginPage';
import { signInToWebApp } from '../../pages/fees/AccountOffice';
import { FamilyLeavesPage } from '../../pages/leaves/FamilyLeavesPage';
import { SchoolLeavesPage } from '../../pages/leaves/SchoolLeavesPage';

// Not serial: a bug repro failing must not skip the rest. A worker restart reuses this run's tenant (fixtures/leave.ts).
test.describe.configure({ mode: 'default' });

let w: L.LeaveSchool;
const fivexx: string[] = [];
const today = L.todayPkt();

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(L.EVIDENCE_DIR, `${name}.png`), fullPage: true });

async function parentPage(browser: Browser, parent: FreshParent = w.parent): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: L.FAMILY_URL, ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  await page.goto('/leaves');
  await new LoginPage(page).signIn(parent.email, parent.password);
  await new FamilyLeavesPage(page).expectLoaded();
  return page;
}

async function schoolPage(browser: Browser, owner = w.owner): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  await signInToWebApp(page, owner.credentials());
  return page;
}

/** Fills and sends the form in the UI; returns the POST /family/leaves status. */
async function sendViaUi(fl: FamilyLeavesPage, page: Page, child: L.LinkedChild, from: string, to: string, reason: string, school?: string) {
  await fl.openForm();
  await fl.pickChild(child.name);
  if (school) await fl.school(school).check();
  await fl.fillDates(L.ddmmyyyy(from), L.ddmmyyyy(to));
  await fl.reason.fill(reason);
  const post = page.waitForResponse((r) => r.request().method() === 'POST' && /\/family\/leaves$/.test(r.url()), { timeout: 30_000 }).catch(() => null);
  await fl.send.click();
  const res = await post;
  return res?.status() ?? 0;
}

test.beforeAll(async () => {
  test.setTimeout(10 * 60_000);
  w = await L.seedLeaveSchool('submit');
});

// HTTP 500 watch: every UI page a test opens records 5xx responses; none is allowed.
test.afterEach(async ({}, info) => {
  const seen = fivexx.splice(0);
  if (seen.length) L.saveEvidence(`submit-5xx-${info.title.slice(0, 24).replace(/\W+/g, '-')}.json`, seen);
  expect(seen, 'HTTP 5xx seen by the browser').toEqual([]);
});

test('AC1: Play Group child — child picked, its school preselected, request is Pending for the parent and on the school Leaves page @critical', async ({ browser }) => {
  const pg = await L.linkedChild(w, w.playGroup, 'Pgsubmit');
  await L.linkedChild(w, w.ninth, 'Ninsibling'); // a second child, so the parent really has to choose
  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);

  await fl.openForm();
  await expect(fl.schoolHint, 'no school cards before a child is chosen (two children)').toHaveText('Choose a child to see their schools.');
  await fl.pickChild(pg.name);
  const radios = fl.schoolGroup.getByRole('radio');
  await expect(radios, 'one card per school the child is at').toHaveCount(1);
  await expect(radios.first(), 'a child at one school has it preselected').toBeChecked();
  const cards = await fl.schoolCards();
  L.saveEvidence('ac1-pg-school-card.json', { cards, classLabel: pg.classLabel });
  expect(cards[0]).toContain(pg.schoolName);
  expect(cards[0], 'the card names the Play Group class').toMatch(/Play Group/);
  await shot(page, 'ac1-parent-form-play-group');
  await fl.cancel.click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible().catch(() => false)) await discard.click();

  const reason = `QA559 family trip ${L.letters(4)}`;
  const status = await sendViaUi(fl, page, pg, today, today, reason);
  expect(status, 'POST /family/leaves').toBe(201);
  await expect(fl.sentAlert).toBeVisible();
  await expect(fl.sentAlert).toContainText(pg.name);
  const mine = (await L.familyLeaves(w.parent)).find((r) => r.childId === pg.learnerId)!;
  expect(mine, 'request listed on GET /family/leaves').toBeTruthy();
  await expect(fl.status(mine.requestId)).toHaveAttribute('data-leave-status', String(L.STATUS.Pending));
  await expect(fl.status(mine.requestId)).toHaveText(/Waiting for school/);
  await expect(fl.request(mine.requestId)).toContainText(reason);
  await shot(page, 'ac1-parent-list-pending');

  // School side: the worker projects the request; wait, then check the Leaves page.
  const row = await L.waitSchoolRow(w.owner.api, pg.studentId);
  expect(row.status).toBe(L.STATUS.Pending);
  expect(row.reason).toBe(reason);
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  const r = sl.row(pg.name);
  await expect(r).toBeVisible();
  await expect(r.locator('[data-leave-status]')).toHaveAttribute('data-leave-status', 'Pending');
  await expect(r.locator('[data-leave-status]')).toHaveText('Pending');
  await expect(r.locator('[data-leave-reason]')).toHaveText(reason);
  await expect(r.locator('[data-leave-dates]')).toHaveText(L.dayText(today));
  const rowText = (await r.innerText()).replace(/\s+/g, ' ');
  L.saveEvidence('ac1-school-row-play-group.txt', rowText);
  expect(rowText, 'class shown on the school row').toMatch(/Play Group/);
  await shot(sp, 'ac1-school-leaves-pending-play-group');
});

test('AC1: 9th child — school card and school row name the 9th class; request Pending on both sides', async ({ browser }) => {
  const ni = await L.linkedChild(w, w.ninth, 'Ninsubmit');
  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);
  await fl.openForm();
  await fl.pickChild(ni.name);
  await expect(fl.schoolGroup.getByRole('radio').first()).toBeChecked();
  const cards = await fl.schoolCards();
  L.saveEvidence('ac1-9th-school-card.json', { cards, classLabel: ni.classLabel });
  expect(cards[0]).toMatch(/9th/i);
  await shot(page, 'ac1-parent-form-9th');
  await fl.cancel.click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible().catch(() => false)) await discard.click();

  const from = L.pastWorkingDay(1);
  const status = await sendViaUi(fl, page, ni, from, today, 'QA559 dentist visit');
  expect(status).toBe(201);
  const row = await L.waitSchoolRow(w.owner.api, ni.studentId);
  expect(row.status).toBe(L.STATUS.Pending);
  expect(row.schoolDays).toBe(L.workingDays(from, today).length);
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  const r = sl.row(ni.name);
  await expect(r.locator('[data-leave-status]')).toHaveText('Pending');
  const rowText = (await r.innerText()).replace(/\s+/g, ' ');
  L.saveEvidence('ac1-school-row-9th.txt', rowText);
  expect(rowText).toMatch(/9th/i);
  await shot(sp, 'ac1-school-leaves-pending-9th');
});

test('C1: parent form school card shows the registrar class label — "Play Group (A)" and "9th (A)"-style, not "Play Group-K (A)" / "9Th-9 (A)"', async ({ browser }) => {
  const pg = await L.linkedChild(w, w.playGroup, 'Pglabel');
  const ni = await L.linkedChild(w, w.ninth, 'Ninlabel');
  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);
  await fl.openForm();
  await fl.pickChild(pg.name);
  const pgCard = (await fl.schoolCards())[0];
  await shot(page, 'C1-parent-form-play-group-label');
  await fl.pickChild(ni.name);
  const niCard = (await fl.schoolCards())[0];
  await shot(page, 'C1-parent-form-9th-label');
  L.saveEvidence('C1-labels.json', {
    pgCard, niCard,
    api: { pg: pg.classLabel, ni: ni.classLabel },
    invitePreview: { pg: pg.invitePreview?.classSectionLabel, ni: ni.invitePreview?.classSectionLabel },
  });
  // The registrar's label (Core ToClassSectionLabel): grade K is not appended; an ordinal stays "9th".
  // Cycle 2 (fix 92983036, CU-z94x8efp7q): exact strings, on the card and on GET /family/children schools[].classLabel.
  expect(pgCard, 'Play Group card').toContain('Play Group (A)');
  expect(pgCard).not.toMatch(/Play Group-K/i);
  expect(niCard, '9th card').toMatch(/9th(-9)? \(A\)/);
  expect(niCard, '9th card').not.toMatch(/9Th/);
  expect(pg.classLabel, 'GET /family/children classLabel (Play Group)').toBe('Play Group (A)');
  expect(ni.classLabel, 'GET /family/children classLabel (9th)').toMatch(/^9th(-9)? \(A\)$/);
  // The redeem preview (what /join shows) goes through the same helper.
  expect(pg.invitePreview?.classSectionLabel, 'redeem preview classSectionLabel (Play Group)').toBe('Play Group (A)');
  expect(ni.invitePreview?.classSectionLabel, 'redeem preview classSectionLabel (9th)').toMatch(/^9th(-9)? \(A\)$/);
});

test('Two schools: a child at two schools shows both cards, nothing preselected; the request lands on the chosen school only', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const second = await L.seedSecondSchool('submit2');
  const a = await L.linkedChild(w, w.ninth, 'Twoschool');
  const sid2 = await L.quickAdd(second.owner, second.cls, a.name, w.parent.phone);
  await L.linkStudent(second.owner, w.parent, sid2, a.learnerId);
  const atB = await L.waitForChildAtSchool(w.parent, a.name, second.owner.schoolName);
  expect(atB.learnerId, 'same learner at both schools').toBe(a.learnerId);

  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);
  await fl.openForm();
  await fl.pickChild(a.name);
  const radios = fl.schoolGroup.getByRole('radio');
  await expect(radios).toHaveCount(2);
  await expect(radios.nth(0)).not.toBeChecked();
  await expect(radios.nth(1)).not.toBeChecked();
  const cards = await fl.schoolCards();
  L.saveEvidence('two-schools-cards.json', cards);
  expect(cards.join(' | ')).toContain(a.schoolName);
  expect(cards.join(' | ')).toContain(atB.schoolName);
  await shot(page, 'two-schools-form');

  // Sending without a school is refused in the form.
  await fl.fillDates(L.ddmmyyyy(today), L.ddmmyyyy(today));
  await fl.reason.fill('QA559 two schools');
  await fl.send.click();
  await expect(fl.drawer.getByText('Choose a school.')).toBeVisible();
  await fl.school(atB.schoolName).check();
  const post = page.waitForResponse((r) => r.request().method() === 'POST' && /\/family\/leaves$/.test(r.url()));
  await fl.send.click();
  expect((await post).status()).toBe(201);
  await expect(fl.sentAlert).toContainText(atB.schoolName);

  const rowB = await L.waitSchoolRow(second.owner.api, sid2);
  expect(rowB.status).toBe(L.STATUS.Pending);
  // Give the worker time to (wrongly) land it on school A too, then check it did not.
  await new Promise((r) => setTimeout(r, 8_000));
  const onA = (await L.schoolLeaves(w.owner.api)).items.filter((r) => r.studentId === a.studentId);
  expect(onA, 'school A must not receive a request sent to school B').toHaveLength(0);
  const sp = await schoolPage(browser, second.owner);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  await expect(sl.row(a.name).locator('[data-leave-status]')).toHaveText('Pending');
  await shot(sp, 'two-schools-school-b-pending');
});

test('Date bounds — form: start more than 7 days back, more than 60 days ahead, or a span over 30 days is refused before sending', async ({ browser }) => {
  const c = await L.linkedChild(w, w.playGroup, 'Pgbounds');
  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/family\/leaves$/.test(r.url())) posts.push(r.url()); });
  await fl.openForm();
  await fl.pickChild(c.name);
  await fl.reason.fill('QA559 bounds');

  const cases: Array<{ from: string; to: string; message: RegExp; name: string }> = [
    // The DateInput enforces its Min/Max itself ("Choose a date on or after …"); the page's Validate gives the rest.
    { name: 'back-8', from: L.addDays(today, -8), to: L.addDays(today, -8), message: new RegExp(`Leave can start at most 7 days ago\\.|Choose a date on or after ${L.ddmmyyyy(L.addDays(today, -7))}`) },
    { name: 'ahead-61', from: L.addDays(today, 61), to: L.addDays(today, 61), message: new RegExp(`Leave can start at most 60 days from today\\.|Choose a date on or before ${L.ddmmyyyy(L.addDays(today, 60))}`) },
    { name: 'span-31', from: L.addDays(today, 1), to: L.addDays(today, 31), message: /A leave request can cover at most 30 days\./ },
    { name: 'to-before-from', from: L.addDays(today, 3), to: L.addDays(today, 2), message: new RegExp(`The last day cannot be before the first day\\.|Choose a date on or after ${L.ddmmyyyy(L.addDays(today, 3))}`) },
  ];
  const seen: Record<string, string> = {};
  for (const tc of cases) {
    await fl.firstDay.fill('');
    await fl.lastDay.fill('');
    await fl.fillDates(L.ddmmyyyy(tc.from), L.ddmmyyyy(tc.to));
    await fl.send.click();
    const err = fl.drawer.getByText(tc.message).first();
    await expect(err, tc.name).toBeVisible();
    seen[tc.name] = await err.innerText();
    await shot(page, `bounds-form-${tc.name}`);
  }
  L.saveEvidence('bounds-form-messages.json', seen);
  expect(posts, 'nothing is sent while the form is invalid').toHaveLength(0);
});

test('Date bounds — API agrees with the form: today−7 and today+60 accepted, today−8 / today+61 / 31 days / Sunday only / short reason refused (cycle-0 item 7)', async () => {
  const c = await L.linkedChild(w, w.ninth, 'Ninbounds');
  const sundayAhead = (() => { let d = L.addDays(today, 1); while (!L.isSunday(d)) d = L.addDays(d, 1); return d; })();
  const probes = [
    { name: 'back-7 ok', from: L.addDays(today, -7), to: L.addDays(today, -7), reason: 'QA559 api', want: 201 },
    { name: 'ahead-60 ok', from: L.addDays(today, 60), to: L.addDays(today, 60), reason: 'QA559 api', want: 201 },
    { name: 'span-30 ok', from: L.addDays(today, 20), to: L.addDays(today, 49), reason: 'QA559 api', want: 201 },
    { name: 'back-8', from: L.addDays(today, -8), to: L.addDays(today, -8), reason: 'QA559 api', want: 400, field: /FromDate/i, msg: /at most 7 days ago/ },
    { name: 'ahead-61', from: L.addDays(today, 61), to: L.addDays(today, 61), reason: 'QA559 api', want: 400, field: /FromDate/i, msg: /at most 60 days from today/ },
    { name: 'span-31', from: L.addDays(today, 1), to: L.addDays(today, 31), reason: 'QA559 api', want: 400, field: /ToDate/i, msg: /at most 30 days/ },
    { name: 'sunday-only', from: sundayAhead, to: sundayAhead, reason: 'QA559 api', want: 400, field: /ToDate/i, msg: /no school days/ },
    { name: 'reason-2', from: L.addDays(today, 2), to: L.addDays(today, 2), reason: 'ab', want: 400, field: /Reason/i, msg: /a little more detail/ },
    { name: 'reason-501', from: L.addDays(today, 2), to: L.addDays(today, 2), reason: 'x'.repeat(501), want: 400, field: /Reason/i, msg: /up to 500 characters/ },
  ];
  const out: Record<string, unknown> = {};
  for (const p of probes) {
    const res = await L.submitLeave(w.parent, c, p.from, p.to, p.reason);
    out[p.name] = { from: p.from, to: p.to, status: res.status, body: res.body.slice(0, 400) };
    expect(res.status, `${p.name}: ${res.body.slice(0, 300)}`).toBe(p.want);
    if (p.want === 400) {
      const body = JSON.parse(res.body);
      const errors = body.errors ?? body.Errors ?? {};
      const key = Object.keys(errors).find((k) => p.field!.test(k));
      expect(key, `${p.name}: error keyed by field, got ${JSON.stringify(errors)}`).toBeTruthy();
      expect(String(errors[key!]), p.name).toMatch(p.msg!);
    }
  }
  L.saveEvidence('bounds-api-probes.json', out);
});

test('Overlap (cycle-0 item 8): a second overlapping request is a 409 in the form; a simultaneous double submit never leaves two school-Pending requests and the parent sees the second refused', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await L.linkedChild(w, w.playGroup, 'Pgoverlap');
  // 1. Sequential: the form maps the 409 to the First day field.
  const first = await L.submitLeave(w.parent, c, L.addDays(today, 3), L.addDays(today, 5), 'QA559 first');
  expect(first.status).toBe(201);
  const page = await parentPage(browser);
  const fl = new FamilyLeavesPage(page);
  const status = await sendViaUi(fl, page, c, L.addDays(today, 4), L.addDays(today, 6), 'QA559 overlapping');
  expect(status).toBe(409);
  await expect(fl.drawer.getByText('You already have a leave request for some of these dates.')).toBeVisible();
  await shot(page, 'overlap-form-409');

  // 2. Race: fire pairs of identical-range submits at once until both are accepted (or give up after 4 tries).
  const tries: unknown[] = [];
  let raced: { a: string; b: string; from: string } | null = null;
  for (let i = 0; i < 4 && !raced; i++) {
    const from = L.addDays(today, 10 + i * 3);
    const [x, y] = await Promise.all([
      L.submitLeave(w.parent, c, from, from, `QA559 race ${i}a`),
      L.submitLeave(w.parent, c, from, from, `QA559 race ${i}b`),
    ]);
    tries.push({ from, x: x.status, y: y.status });
    if (x.status === 201 && y.status === 201) raced = { a: JSON.parse(x.body).requestId, b: JSON.parse(y.body).requestId, from };
  }
  L.saveEvidence('overlap-race-tries.json', { tries, raced });
  // Whatever happened, the school must never hold two overlapping open applications for the child.
  await expect(async () => {
    const rows = (await L.schoolLeaves(w.owner.api)).items.filter((r) => r.studentId === c.studentId && r.status !== L.STATUS.Rejected);
    for (const a of rows) for (const b of rows) if (a.id !== b.id) expect(a.fromDate <= b.toDate && a.toDate >= b.fromDate, `overlap ${a.id} / ${b.id}`).toBe(false);
  }).toPass({ timeout: 30_000, intervals: [3_000] });
  if (!raced) {
    test.info().annotations.push({ type: 'note', description: 'the double submit never raced (one 409 each time); the school-side re-check was not exercised' });
    return;
  }
  // The parent must not be left thinking both were accepted: one stays Pending, the other becomes "Not approved" with the reason.
  let settled: L.FamilyLeaveItem[] = [];
  await expect(async () => {
    settled = (await L.familyLeaves(w.parent)).filter((r) => r.requestId === raced!.a || r.requestId === raced!.b);
    expect(settled.map((r) => r.status).sort()).toEqual([L.STATUS.Pending, L.STATUS.Rejected]);
  }).toPass({ timeout: 90_000, intervals: [2_000] });
  L.saveEvidence('overlap-race-settled.json', settled);
  const refused = settled.find((r) => r.status === L.STATUS.Rejected)!;
  expect(refused.rejectionReason).toBe('Another leave request for some of these dates is already with the school.');
  const pending = (await L.schoolLeaves(w.owner.api, 'Pending')).items.filter((r) => r.studentId === c.studentId && r.fromDate === raced!.from);
  expect(pending, 'exactly one school-Pending application for the raced date').toHaveLength(1);
  await page.reload();
  await fl.expectLoaded();
  await expect(fl.status(refused.requestId)).toHaveText(/Not approved/);
  await expect(fl.request(refused.requestId).locator('[data-leave-reply]')).toContainText('Another leave request');
  await shot(page, 'overlap-race-parent-sees-refusal');
});

test('Isolation: another family sees none of these requests and cannot submit for this child (404); family menu has Leave and no Payments item (cycle-0 item 5)', async ({ browser }) => {
  const c = await L.linkedChild(w, w.playGroup, 'Pgisolate');
  const mine = await L.submitLeave(w.parent, c, L.addDays(today, 1), L.addDays(today, 1), 'QA559 isolation');
  expect(mine.status).toBe(201);
  const other = await createFamilyParent();
  const theirs = await L.familyLeaves(other);
  expect(theirs, 'a new household lists no requests').toHaveLength(0);
  const steal = await L.submitLeave(other, c, L.addDays(today, 2), L.addDays(today, 2), 'QA559 not my child');
  expect(steal.status, steal.body).toBe(404);
  const children = await callFamilyApi(other, 'GET', '/family/children');
  L.saveEvidence('isolation-probe.json', { theirs, steal, otherChildren: children.body.slice(0, 300) });

  const page = await parentPage(browser, other);
  const fl = new FamilyLeavesPage(page);
  await expect(fl.list).toHaveCount(0);
  await expect(page.getByText(c.name)).toHaveCount(0);
  const nav = page.getByRole('complementary', { name: 'Main navigation' }).getByRole('navigation');
  const items = (await nav.getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+v$/, '').trim());
  L.saveEvidence('family-nav-items.json', items);
  expect(items).toEqual(['Home', 'Exams & Datesheet', 'Fees', 'Purchases', 'Leave']);
  await shot(page, 'isolation-other-parent');
});
