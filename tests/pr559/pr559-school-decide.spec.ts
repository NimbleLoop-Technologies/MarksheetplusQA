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
  // Cycle 2: assert the All view while it is on screen (cycle 1 never got this far: toAll was empty).
  expect(toAll.some((u) => !/status=/.test(u)), 'switching to All fetches every application').toBe(true);
  await expect(sl.row(decided.child.name).locator('[data-leave-status]'), 'All lists the approved application').toHaveText('Approved');
  await expect(sl.row(open.child.name).locator('[data-leave-status]'), 'All lists the pending application too').toHaveText('Pending');

  pagedCalls.length = 0;
  await sl.showPending.click();
  await sl.expectLoaded('pending');
  await sp.waitForTimeout(3_000);
  await shot(sp, 'C2-toggle-back-to-pending');
  const toPending = [...pagedCalls];
  L.saveEvidence('C2-toggle.json', { toAll, allShowsDecided, toPending, pendingShowsDecided: await sl.row(decided.child.name).count() });

  expect(allShowsDecided, 'All listed the approved application (counted while All was shown)').toBe(1);
  await expect(sl.row(decided.child.name), 'Pending only does not list a decided application').toHaveCount(0);
  // Cycle 2 (fix 92983036): switching back to Pending refetches with status=Pending.
  expect(toPending.some((u) => /status=Pending/i.test(u)), 'switching to Pending only fetches the pending view').toBe(true);
  await expect(sl.row(open.child.name).locator('[data-leave-status]'), 'Pending only still lists the open application').toHaveText('Pending');
});

test('C2: after approving the last pending application in the page, "All applications" lists it (not "No leave applications yet") without a reload; "Pending only" drops it; direct ?view=all still works', async ({ browser }) => {
  const last = await pendingApplication(w.playGroup, 'Pglastpend');
  // Make it the school's only pending application (anything else pending here is this spec's own throwaway data).
  for (const r of (await L.schoolLeaves(w.owner.api, 'Pending')).items.filter((x) => x.id !== last.row.id)) {
    expect((await w.owner.api.post(`leaves/${r.id}/approve`, { data: { expectedVersion: r.version } })).status(), `approve leftover ${r.id}`).toBe(200);
  }
  expect((await L.schoolLeaves(w.owner.api, 'Pending')).totalCount, 'exactly one pending before the in-page approve').toBe(1);

  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  const pagedCalls: string[] = [];
  let fullLoads = 0;
  sp.on('request', (r) => { if (/\/leaves\/paged/.test(r.url())) pagedCalls.push(r.url()); });
  await sl.goto();
  sp.on('load', () => { fullLoads++; });
  await expect(sl.row(last.child.name).locator('[data-leave-status]')).toHaveText('Pending');
  await sl.approve(last.child.name);
  await expect(sl.toasts.getByText(/Leave approved/).first()).toBeVisible();
  await expect(sl.row(last.child.name)).toHaveCount(0);
  await expect(sl.emptyTitle('No leave applications waiting'), 'Pending view is empty after the last approve').toBeVisible();
  await shot(sp, 'C2-last-pending-approved-pending-empty');

  pagedCalls.length = 0;
  await sl.showAll.click();
  await expect(sl.root).toHaveAttribute('data-view', 'all');
  await expect(sl.heading).toHaveText('All leave applications');
  const r = sl.row(last.child.name);
  await expect(r.locator('[data-leave-status]'), 'All lists the just-approved application').toHaveText('Approved');
  await expect(sl.emptyTitle('No leave applications yet'), 'All is not the first-run empty state').toHaveCount(0);
  await shot(sp, 'C2-last-pending-approved-toggle-all');
  const toAll = [...pagedCalls];
  expect(toAll.some((u) => !/status=/.test(u)), 'All refetched /leaves/paged without a status').toBe(true);

  pagedCalls.length = 0;
  await sl.showPending.click();
  await expect(sl.root).toHaveAttribute('data-view', 'pending');
  await expect(sl.row(last.child.name), 'Pending only drops the approved row').toHaveCount(0);
  await expect(sl.emptyTitle('No leave applications waiting')).toBeVisible();
  await shot(sp, 'C2-last-pending-approved-toggle-back-pending');
  const toPending = [...pagedCalls];
  expect(toPending.some((u) => /status=Pending/i.test(u)), 'Pending only refetched with status=Pending').toBe(true);
  expect(fullLoads, 'the toggles are in-page (no full page reload)').toBe(0);

  await sl.goto('all');
  await expect(sl.row(last.child.name).locator('[data-leave-status]'), 'direct ?view=all').toHaveText('Approved');
  await shot(sp, 'C2-direct-view-all');
  L.saveEvidence('C2-last-pending.json', { toAll, toPending, fullLoadsDuringToggles: fullLoads });
});

test('Search (new in 92983036): student-name search on Leaves — part of the name, case-insensitive, per view; "No matches" + Clear search; resets on toggle', async ({ browser }) => {
  const a = await pendingApplication(w.playGroup, 'Srchpg');
  const b = await pendingApplication(w.ninth, 'Srchnin');
  // A decided one, to check the search respects the view.
  const d = await pendingApplication(w.ninth, 'Srchdone');
  expect((await w.owner.api.post(`leaves/${d.row.id}/approve`, { data: { expectedVersion: d.row.version } })).status()).toBe(200);
  const surnameA = a.child.name.split(' ')[1];
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  const searches: string[] = [];
  sp.on('request', (r) => { if (/\/leaves\/paged/.test(r.url())) searches.push(r.url()); });
  await sl.goto();
  await expect(sl.search, 'search box').toBeVisible();
  await expect(sl.row(a.child.name)).toBeVisible();
  await expect(sl.row(b.child.name)).toBeVisible();

  // Part of the surname, upper-cased: matches A only.
  const part = surnameA.slice(1, 5).toUpperCase();
  await sl.search.fill(part);
  await expect(sl.row(b.child.name)).toHaveCount(0);
  await expect(sl.row(a.child.name)).toBeVisible();
  expect(searches.some((u) => new URL(u).searchParams.get('search')?.toLowerCase() === part.toLowerCase() && /status=Pending/i.test(u)), 'sent to the server with the Pending status').toBe(true);
  await shot(sp, 'search-pending-partial-match');

  // A decided student's name in the Pending view: no matches, with Clear search.
  const nope = d.child.name.split(' ')[1].toLowerCase();
  await sl.search.fill(nope);
  await expect(sl.noMatches).toBeVisible();
  await expect(sl.noMatches).toContainText(`No matches for "${nope}"`);
  await expect(sl.noMatches).toContainText('Try a different spelling or part of the name.');
  await shot(sp, 'search-pending-no-matches');
  await sl.clearSearch.click();
  await expect(sl.search).toHaveValue('');
  await expect(sl.row(a.child.name)).toBeVisible();
  await expect(sl.row(b.child.name)).toBeVisible();
  await expect(sl.noMatches).toHaveCount(0);

  // A search typed in Pending does not carry into All; All searches its own (decided) rows.
  await sl.search.fill(part);
  await expect(sl.row(b.child.name)).toHaveCount(0);
  await sl.showAll.click();
  await expect(sl.root).toHaveAttribute('data-view', 'all');
  await expect(sl.search, 'search resets on the view toggle').toHaveValue('');
  await expect(sl.row(b.child.name), 'All unfiltered after the toggle').toBeVisible();
  await sl.search.fill(nope);
  await expect(sl.row(d.child.name).locator('[data-leave-status]'), 'All finds the approved student').toHaveText('Approved');
  await expect(sl.row(a.child.name)).toHaveCount(0);
  await shot(sp, 'search-all-finds-approved');
  L.saveEvidence('search-ui-requests.json', searches.map((u) => new URL(u).search));
});

test('Search API (new in 92983036): GET /leaves/paged?search= — 100 chars ok, 101 → 400 on "search"; trimmed, case-insensitive; % and _ are literal; combines with status — never 5xx', async () => {
  const a = await pendingApplication(w.playGroup, 'Srchapi');
  const api = w.owner.api;
  const out: Record<string, unknown> = {};
  const get = async (name: string, params: Record<string, string>) => {
    const res = await api.get('leaves/paged', { params: { page: '1', pageSize: '100', ...params } });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { /* not json */ }
    out[name] = { params, status: res.status(), totalCount: body?.totalCount, hasAny: body?.hasAny, names: (body?.items ?? []).map((i: any) => i.studentName), errors: body?.errors };
    expect(res.status(), `${name}: ${text.slice(0, 300)}`).toBeLessThan(500);
    return { status: res.status(), body };
  };
  const all = await get('no search', {});
  const total = all.body.totalCount as number;
  expect(total, 'this school has applications').toBeGreaterThan(1);

  const surname = a.child.name.split(' ')[1];
  const padded = await get('padded upper-case surname', { search: `  ${surname.toUpperCase()}  ` });
  expect(padded.status).toBe(200);
  expect(padded.body.items.map((i: any) => i.studentName)).toEqual([a.child.name]);

  const pend = await get('surname + Pending', { search: surname, status: 'Pending' });
  expect(pend.body.items.map((i: any) => i.studentName)).toEqual([a.child.name]);
  const appr = await get('surname + Approved', { search: surname, status: 'Approved' });
  expect(appr.body.totalCount, 'a pending student is not in Approved').toBe(0);
  expect(appr.body.hasAny, 'hasAny stays true when a search/status finds nothing').toBe(true);

  for (const wildcard of ['%', '_', '%%', 'a%']) {
    const r = await get(`literal ${wildcard}`, { search: wildcard });
    expect(r.status).toBe(200);
    expect(r.body.totalCount, `"${wildcard}" is literal, not a wildcard`).toBe(0);
  }
  const blank = await get('blank search', { search: '   ' });
  expect(blank.body.totalCount, 'a blank search lists everything').toBe(total);

  expect((await get('100 chars', { search: 'x'.repeat(100) })).status).toBe(200);
  const long = await get('101 chars', { search: 'x'.repeat(101) });
  expect(long.status).toBe(400);
  const errors = long.body?.errors ?? {};
  const key = Object.keys(errors).find((k) => /^search$/i.test(k));
  expect(key, `error keyed by "search": ${JSON.stringify(errors)}`).toBeTruthy();
  expect(String(errors[key!])).toContain('Search must be 100 characters or fewer.');
  L.saveEvidence('search-api-probes.json', out);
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
