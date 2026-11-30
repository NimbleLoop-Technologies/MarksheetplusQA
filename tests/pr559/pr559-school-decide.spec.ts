/**
 * PR 559 / ClickUp z94x8ebrbh — Leave Management, school side (cycle 1, head e0a626b8).
 *
 * AC2: staff approve or reject a pending application on Classrooms > Leaves; its status updates on the school page and,
 *      after the worker projection, on the parent's Leave list. A rejection needs a reason the parent can see.
 * AC3: the pending badge (GET /modules/badges PendingLeaveApplications, drawn on the Classrooms rail entry) matches the
 *      number of pending applications, and approving/rejecting removes one. Live SignalR updates are NOT built (README):
 *      the badge may update on reload/navigation; a count that is wrong after a reload, or a live push channel, is a bug.
 * Plus decision API edges (stale version 409, decided twice 409, unknown 404, reason > 200 = 400) and an HTTP 5xx watch.
 *
 * Self-seeding (local stack only): one throwaway owner + Play Group/9th classes + one parent. Run with --workers=1.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import * as L from '../../fixtures/leave';
import { LoginPage } from '../../pages/LoginPage';
import { signInToWebApp } from '../../pages/fees/AccountOffice';
import { FamilyLeavesPage } from '../../pages/leaves/FamilyLeavesPage';
import { SchoolLeavesPage } from '../../pages/leaves/SchoolLeavesPage';

// Not serial: a bug repro failing must not skip the rest. A worker restart reuses this run's tenant (fixtures/leave.ts).
test.describe.configure({ mode: 'default' });

let w: L.LeaveSchool;
const fivexx: string[] = [];
const sockets: string[] = [];
const today = L.todayPkt();

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(L.EVIDENCE_DIR, `${name}.png`), fullPage: true });

async function parentPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: L.FAMILY_URL, ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  await page.goto('/leaves');
  await new LoginPage(page).signIn(w.parent.email, w.parent.password);
  await new FamilyLeavesPage(page).expectLoaded();
  return page;
}

async function schoolPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  L.watchSockets(page, sockets);
  await signInToWebApp(page, w.owner.credentials());
  return page;
}

/** A linked child with one Pending school application (submitted through the API, projected by the worker). */
async function pendingApplication(cls: L.SeededClass, first: string, from = today, to = today, reason = `QA559 ${first} ${L.letters(4)}`) {
  const child = await L.linkedChild(w, cls, first);
  const res = await L.submitLeave(w.parent, child, from, to, reason);
  expect(res.status, res.body).toBe(201);
  const requestId = JSON.parse(res.body).requestId as string;
  const row = await L.waitSchoolRow(w.owner.api, child.studentId);
  return { child, requestId, row, reason };
}

/** The number drawn on the Classrooms rail entry ('' when there is no badge). */
async function railBadge(page: Page): Promise<string> {
  const link = new SchoolLeavesPage(page).classroomsRailLink();
  await expect(link).toBeVisible({ timeout: 30_000 });
  // "Classrooms 3" (+ an sr-only "3 leave applications waiting for a decision"); no badge reads just "Classrooms".
  const text = (await link.innerText()).replace(/\s+/g, ' ').trim();
  return /^Classrooms\s*(\d+)/.exec(text)?.[1] ?? '';
}

test.beforeAll(async () => {
  test.setTimeout(10 * 60_000);
  w = await L.seedLeaveSchool('decide');
});

test.afterEach(async ({}, info) => {
  const seen = fivexx.splice(0);
  if (seen.length) L.saveEvidence(`decide-5xx-${info.title.slice(0, 24).replace(/\W+/g, '-')}.json`, seen);
  expect(seen, 'HTTP 5xx seen by the browser').toEqual([]);
});

test('AC2 approve (Play Group): Approve on the Leaves page moves the row out of Pending, All shows Approved, the parent sees Approved @critical', async ({ browser }) => {
  const { child, requestId } = await pendingApplication(w.playGroup, 'Pgapprove');
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  await expect(sl.row(child.name).locator('[data-leave-status]')).toHaveText('Pending');
  await sl.approve(child.name);
  await expect(sl.toasts.getByText(/Leave approved/).first()).toBeVisible();
  await expect(sl.row(child.name), 'gone from the Pending view').toHaveCount(0);
  await shot(sp, 'ac2-school-after-approve-pending-view');
  // Loaded directly: the in-page toggle does not reload the table (C2, its own test below).
  await sl.goto('all');
  const r = sl.row(child.name);
  await expect(r.locator('[data-leave-status]')).toHaveAttribute('data-leave-status', 'Approved');
  await expect(r.locator('[data-leave-decided]')).toContainText(/Approved \d{1,2} \w{3} \d{4}/);
  await expect(r.locator('[data-action=approve]'), 'a decided row has no Approve').toHaveCount(0);
  await shot(sp, 'ac2-school-all-approved');

  const mirrored = await L.waitFamilyStatus(w.parent, requestId, L.STATUS.Approved);
  expect(mirrored.rejectionReason).toBeNull();
  const fp = await parentPage(browser);
  const fl = new FamilyLeavesPage(fp);
  await expect(fl.status(requestId)).toHaveText(/Approved/);
  await expect(fl.status(requestId)).toHaveAttribute('data-leave-status', String(L.STATUS.Approved));
  await shot(fp, 'ac2-parent-approved');
});

test('AC2 reject (9th): Reject needs a reason; the row shows Rejected with "Reply: …"; the parent sees Not approved and the school\'s reply @critical', async ({ browser }) => {
  const { child, requestId } = await pendingApplication(w.ninth, 'Ninreject', L.addDays(today, 1), L.addDays(today, 2));
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  await sl.openReject(child.name);
  await expect(sl.rejectDialog).toContainText(child.name);
  await sl.confirmReject.click();
  await expect(sl.rejectDialog.getByText('Enter a reason the parent will see.')).toBeVisible();
  await shot(sp, 'ac2-reject-reason-required');
  const reply = `QA559 exams that week, please come ${L.letters(3)}`;
  await sl.rejectReason.fill(reply);
  await sl.confirmReject.click();
  await expect(sl.rejectDialog).toBeHidden();
  await expect(sl.toasts.getByText(/Leave rejected/).first()).toBeVisible();
  await expect(sl.row(child.name)).toHaveCount(0);
  await sl.goto('all');
  const r = sl.row(child.name);
  await expect(r.locator('[data-leave-status]')).toHaveText('Rejected');
  await expect(r.locator('[data-leave-rejection]')).toHaveText(`Reply: ${reply}`);
  await shot(sp, 'ac2-school-all-rejected');

  const mirrored = await L.waitFamilyStatus(w.parent, requestId, L.STATUS.Rejected);
  expect(mirrored.rejectionReason).toBe(reply);
  const fp = await parentPage(browser);
  const fl = new FamilyLeavesPage(fp);
  await expect(fl.status(requestId)).toHaveText(/Not approved/);
  await expect(fl.request(requestId).locator('[data-leave-reply]')).toHaveText(`School's reply: ${reply}`);
  await shot(fp, 'ac2-parent-rejected-with-reply');
});

test('C2: the "All applications" / "Pending only" toggle reloads the list for the view it switches to', async ({ browser }) => {
  // One decided and one pending application, so the two views differ.
  const decided = await pendingApplication(w.playGroup, 'Pgtogdone');
  expect((await w.owner.api.post(`leaves/${decided.row.id}/approve`, { data: { expectedVersion: decided.row.version } })).status()).toBe(200);
  const open = await pendingApplication(w.ninth, 'Nintogopen');
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  const pagedCalls: string[] = [];
  sp.on('request', (r) => { if (/\/leaves\/paged/.test(r.url())) pagedCalls.push(r.url()); });

  await sl.goto();
  await expect(sl.row(open.child.name)).toBeVisible();
  await expect(sl.row(decided.child.name)).toHaveCount(0);
  pagedCalls.length = 0;
  await sl.showAll.click();
  await sl.expectLoaded('all');
  await expect(sl.heading).toHaveText('All leave applications');
  await sp.waitForTimeout(3_000);
  await shot(sp, 'C2-toggle-to-all');
  const toAll = [...pagedCalls];
  const allShowsDecided = await sl.row(decided.child.name).count();

  pagedCalls.length = 0;
  await sl.showPending.click();
  await sl.expectLoaded('pending');
  await sp.waitForTimeout(3_000);
  await shot(sp, 'C2-toggle-back-to-pending');
  const toPending = [...pagedCalls];
  L.saveEvidence('C2-toggle.json', { toAll, allShowsDecided, toPending, pendingShowsDecided: await sl.row(decided.child.name).count() });

  expect(toAll.some((u) => !/status=/.test(u)), 'switching to All fetches every application').toBe(true);
  await expect(sl.row(decided.child.name).locator('[data-leave-status]'), 'All lists the approved application').toHaveText('Approved');
  // (Only reached once the first half is fixed.)
  await expect(sl.row(decided.child.name), 'Pending only does not list a decided application').toHaveCount(0);
});

test('AC2 decision API edges: stale version 409, decided twice 409, unknown id 404, blank / 201-character reason 400 — never 5xx', async () => {
  const a = await pendingApplication(w.playGroup, 'Pgedges');
  const api = w.owner.api;
  const out: Record<string, unknown> = {};
  const call = async (name: string, url: string, data: unknown) => {
    const res = await api.post(url, { data });
    out[name] = { status: res.status(), body: (await res.text()).slice(0, 300) };
    expect(res.status(), `${name}: ${JSON.stringify(out[name])}`).toBeLessThan(500);
    return res.status();
  };
  expect(await call('reject blank', `leaves/${a.row.id}/reject`, { expectedVersion: a.row.version, reason: '   ' })).toBe(400);
  expect(await call('reject 201', `leaves/${a.row.id}/reject`, { expectedVersion: a.row.version, reason: 'r'.repeat(201) })).toBe(400);
  expect(await call('approve stale', `leaves/${a.row.id}/approve`, { expectedVersion: a.row.version + 5 })).toBe(409);
  expect(await call('approve unknown', 'leaves/00000000-0000-0000-0000-000000000000/approve', { expectedVersion: 1 })).toBe(404);
  expect(await call('reject 200 ok', `leaves/${a.row.id}/reject`, { expectedVersion: a.row.version, reason: 'r'.repeat(200) })).toBe(200);
  expect(await call('approve after reject', `leaves/${a.row.id}/approve`, { expectedVersion: a.row.version + 1 })).toBe(409);
  expect(await call('reject twice', `leaves/${a.row.id}/reject`, { expectedVersion: a.row.version + 1, reason: 'again' })).toBe(409);
  L.saveEvidence('ac2-decision-api-edges.json', out);
  // Rejection writes no attendance.
  expect(await L.attendanceRows(a.child.studentId, today, today)).toEqual([]);
});

test('AC3: the Classrooms badge equals the pending count after reload; +2 after two submits, back after one approve and one reject; no live socket', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const pendingTotal = async () => (await L.schoolLeaves(w.owner.api, 'Pending')).totalCount;
  const counts: Record<string, unknown> = {};
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);

  const before = await pendingTotal();
  expect((await L.badges(w.owner.api)).pendingLeaveApplications, 'API badge = pending total').toBe(before);
  await sl.goto();
  // The rail paints first; the counts arrive with GET /modules/badges just after.
  await expect.poll(() => railBadge(sp), { timeout: 30_000 }).toBe(before === 0 ? '' : String(before));
  counts.before = { api: before, rail: await railBadge(sp) };

  const a = await pendingApplication(w.playGroup, 'Pgbadge');
  const b = await pendingApplication(w.ninth, 'Ninbadge');
  expect(await pendingTotal()).toBe(before + 2);
  expect((await L.badges(w.owner.api)).pendingLeaveApplications).toBe(before + 2);
  await sp.reload();
  await sl.expectLoaded();
  await expect.poll(() => railBadge(sp), { timeout: 30_000 }).toBe(String(before + 2));
  counts.afterTwo = { api: before + 2, rail: await railBadge(sp) };
  const desc = await sl.classroomsRailLink().evaluate((el) => el.textContent ?? '');
  counts.railDescription = desc.replace(/\s+/g, ' ').trim();
  expect(counts.railDescription, 'the badge says what it counts').toMatch(/leave applications? waiting for a decision/);
  await shot(sp, 'ac3-badge-after-two-submits');

  // Decide in the page: the page itself refreshes the badge after a decision (no reload needed here).
  await sl.approve(a.child.name);
  await expect(sl.row(a.child.name)).toHaveCount(0);
  await expect.poll(() => railBadge(sp), { timeout: 30_000 }).toBe(String(before + 1));
  counts.afterApprove = { api: await pendingTotal(), rail: await railBadge(sp) };
  await sl.openReject(b.child.name);
  await sl.rejectReason.fill('QA559 badge check');
  await sl.confirmReject.click();
  await expect(sl.row(b.child.name)).toHaveCount(0);
  await sp.reload();
  await sl.expectLoaded();
  await expect.poll(() => railBadge(sp), { timeout: 30_000 }).toBe(before === 0 ? '' : String(before));
  counts.afterReject = { api: await pendingTotal(), rail: await railBadge(sp) };
  expect((await L.badges(w.owner.api)).pendingLeaveApplications).toBe(before);
  await shot(sp, 'ac3-badge-after-decisions');
  counts.websockets = sockets;
  L.saveEvidence('ac3-badge-counts.json', counts);
  expect(sockets, 'no WebSocket/SignalR channel is opened by the school app').toEqual([]);
});
