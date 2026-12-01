/**
 * PR 559 / ClickUp z94x8ebrbh — Leave Management, attendance (cycle 1, head e0a626b8).
 *
 * AC4: approving marks the student's attendance L for the approved dates (school working days from admission, every
 *      configured sitting; future dates are written up front, the month register hides them until the day arrives).
 * AC5: pending or rejected applications do not mark L.
 * AC6: L is excluded from absence counts everywhere: month register total, student summary / attendance % denominator,
 *      dashboard absences (Absent today, month absences), and a teacher can neither overwrite approved leave with P/A
 *      (register submit or correction) nor set Leave by hand.
 * Play Group (grade K) and 9th (grade 9) each get a full approve -> L path. No host clock faking: today, the last few
 * working days and a couple of future working days.
 *
 * DB SETUP (logged): the two sections THIS file creates are back-dated to the session start so the past-day registers
 * can be taken (the RestApi cannot create a section in the past). Nothing else is written to the DB.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import * as L from '../../fixtures/leave';
import { dbSetup, ok } from '../../fixtures/fees';
import { signInToWebApp } from '../../pages/fees/AccountOffice';
import { SchoolLeavesPage } from '../../pages/leaves/SchoolLeavesPage';
import { AttendanceRegisterPage } from '../../pages/attendance/AttendanceRegisterPage';

test.describe.configure({ mode: 'default' });

let w: L.LeaveSchool;
const fivexx: string[] = [];
const today = L.todayPkt();
const d1 = L.pastWorkingDay(1);
const d2 = L.pastWorkingDay(2);
const d3 = L.pastWorkingDay(3);

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(L.EVIDENCE_DIR, `${name}.png`), fullPage: true });
const dayOf = (isoDate: string) => Number(isoDate.slice(8, 10));

async function schoolPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: L.IGNORE_HTTPS, timezoneId: 'Asia/Karachi', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  L.watch5xx(page, fivexx);
  await signInToWebApp(page, w.owner.credentials());
  return page;
}

async function submitRegister(sectionId: string, date: string, marks: Array<{ studentId: string; status: number }>) {
  const reg = await L.todayRegister(w.owner.api, sectionId, date);
  const all = (reg.students as Array<{ studentId: string }>).map((s) => marks.find((m) => m.studentId === s.studentId) ?? { studentId: s.studentId, status: L.MARK.Present });
  return w.owner.api.post('attendance-register/submit', { data: { sectionId, registerDate: date, sitting: 0, marks: all, expectedVersion: reg.version } });
}

async function approveInUi(browser: Browser, studentName: string) {
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  await sl.approve(studentName);
  await expect(sl.toasts.getByText(/Leave approved/).first()).toBeVisible();
  await expect(sl.row(studentName)).toHaveCount(0);
  return sp;
}

/** Cell code for a student/day from GET /attendance-register/month. */
function monthCode(month: any, studentId: string, day: number): string | undefined {
  return month.students.find((s: any) => s.studentId === studentId)?.cells.find((c: any) => c.day === day)?.code;
}

test.beforeAll(async () => {
  test.setTimeout(10 * 60_000);
  w = await L.seedLeaveSchool('attendance');
  for (const s of [w.playGroup, w.ninth]) {
    await dbSetup(`back-date section ${s.sectionName} (created by this spec) to the session start so past registers open`,
      `update "Sections" set "CreatedDate" = ('2026-09-01'::date - interval '5 hours') where "Id" = '${s.sectionId}' returning "Id"`);
  }
});

test.afterEach(async ({}, info) => {
  const seen = fivexx.splice(0);
  if (seen.length) L.saveEvidence(`attendance-5xx-${info.title.slice(0, 24).replace(/\W+/g, '-')}.json`, seen);
  expect(seen, 'HTTP 5xx seen by the browser').toEqual([]);
});

test('AC4 + AC6 (Play Group): approval turns recorded A and unmarked days into L, keeps the earlier P; totals, summary and dashboard leave L out; teachers cannot overwrite or set L @critical', async ({ browser }) => {
  test.setTimeout(12 * 60_000);
  const a = await L.linkedChild(w, w.playGroup, 'Pgleave');
  const e = await L.linkedChild(w, w.playGroup, 'Pgabsent'); // control: a real absence
  // Teacher registers: d3 a=P e=A; today a=A e=A. d2 and d1 stay unmarked.
  expect((await submitRegister(w.playGroup.sectionId, d3, [{ studentId: a.studentId, status: L.MARK.Present }, { studentId: e.studentId, status: L.MARK.Absent }])).status(), `register ${d3}`).toBe(200);
  expect((await submitRegister(w.playGroup.sectionId, today, [{ studentId: a.studentId, status: L.MARK.Absent }, { studentId: e.studentId, status: L.MARK.Absent }])).status(), 'register today').toBe(200);
  const versionBefore = (await L.todayRegister(w.owner.api, w.playGroup.sectionId)).version;

  const res = await L.submitLeave(w.parent, a, d2, today, 'QA559 wedding in the family');
  expect(res.status, res.body).toBe(201);
  await L.waitSchoolRow(w.owner.api, a.studentId);
  const sp = await approveInUi(browser, a.name);

  // AC4: rows written as Leave (source LeaveApplication) for every working day in [d2, today]; d3's P untouched.
  const rows = await L.attendanceRows(a.studentId, d3, today);
  L.saveEvidence('ac4-pg-attendance-rows.json', rows);
  expect(rows.find((r) => r.date === d3)?.status, `${d3} stays P`).toBe(L.MARK.Present);
  for (const d of L.workingDays(d2, today)) {
    expect(rows.filter((r) => r.date === d).map((r) => [r.status, r.source]), `${d} is approved leave`).toEqual([[L.MARK.Leave, 1]]);
  }
  // The submitted register's version moved, so a stale resubmission is refused.
  const after = await L.todayRegister(w.owner.api, w.playGroup.sectionId);
  expect(after.version, 'register version bumps when approval changes a recorded mark').toBeGreaterThan(versionBefore);
  expect((after.students as any[]).find((s) => s.studentId === a.studentId)?.status, 'today register reads Leave').toBe(L.MARK.Leave);

  // Month register (API + UI): L on d2..today, P on d3; total counts P only.
  const month = await L.monthRegister(w.owner.api, w.playGroup.sectionId, L.monthStart(today));
  L.saveEvidence('ac4-pg-month-register.json', month.students.find((s: any) => s.studentId === a.studentId));
  for (const d of L.workingDays(d2, today)) if (d.slice(0, 7) === today.slice(0, 7)) expect(monthCode(month, a.studentId, dayOf(d)), `month cell ${d}`).toBe('L');
  if (d3.slice(0, 7) === today.slice(0, 7)) expect(monthCode(month, a.studentId, dayOf(d3))).toBe('P');
  const aRow = month.students.find((s: any) => s.studentId === a.studentId);
  const presentThisMonth = (aRow.cells as any[]).reduce((n, c) => n + (String(c.code).match(/P/g)?.length ?? 0), 0);
  expect.soft(aRow.thisMonth, 'AC6: month total counts P only').toBe(presentThisMonth);

  const reg = new AttendanceRegisterPage(sp);
  await reg.gotoMonth(w.playGroup.sectionId, today);
  await expect(reg.month.row(a.name)).toBeVisible();
  expect(await reg.month.code(a.name, dayOf(today)), 'UI month cell today').toBe('L');
  await expect(reg.month.row(a.name).locator(`td[data-day="${dayOf(today)}"]`).getByText('On leave')).toHaveCount(1);
  await expect(reg.month.row(a.name).locator(`td[data-day="${dayOf(today)}"] button`), 'an L cell is not a correction button').toHaveCount(0);
  await expect(sp.locator('[data-month-legend]')).toContainText('L on leave');
  await reg.month.row(a.name).locator(`td[data-day="${dayOf(today)}"]`).scrollIntoViewIfNeeded();
  await reg.month.region.screenshot({ path: path.join(L.EVIDENCE_DIR, 'ac4-month-register-play-group-L.png') });
  await reg.gotoToday(w.playGroup.sectionId);
  await expect(sp.locator(`[data-status-badge="${a.studentId}"][data-on-leave]`)).toHaveText('On leave');
  await expect(sp.getByText(/1 on leave/)).toBeVisible();
  await shot(sp, 'ac4-today-register-play-group-on-leave');

  // AC6: summary / attendance % — L leaves the denominator (d3 P is the only counted sitting).
  const summary = await ok(await w.owner.api.get(`students/${a.studentId}/attendance-summary`), 'attendance-summary');
  L.saveEvidence('ac6-pg-attendance-summary.json', summary);
  expect.soft(summary.presentSittings, 'summary present').toBe(1);
  expect.soft(summary.markedSittings, 'summary denominator excludes L').toBe(1);
  expect.soft(Number(summary.percentage), 'attendance % unaffected by leave').toBe(100);
  await sp.goto(`/registrar/students/${a.studentId}`);
  const caption = sp.locator('[data-gauge="attendance"] [data-gauge-caption]');
  await expect(caption).toBeVisible({ timeout: 30_000 });
  expect.soft(await caption.innerText(), 'profile caption').toMatch(/^1 of 1 sitting this session/);
  await shot(sp, 'ac6-student-profile-attendance');

  // AC6: dashboard — the control student is absent today, the student on leave is not.
  const main = await ok(await w.owner.api.get('dashboard/main'), 'dashboard/main');
  const absences = await ok(await w.owner.api.get('dashboard/absences', { params: { month: today.slice(0, 7) } }), 'dashboard/absences');
  L.saveEvidence('ac6-dashboard.json', { absentToday: main.absentToday, absences });
  expect.soft(main.absentToday?.count, 'Absent today counts only the real absence').toBe(1);
  const absentIds = (absences.days ?? []).flatMap((d: any) => (d.students ?? []).map((s: any) => `${String(d.date ?? d.registerDate).slice(0, 10)}:${s.studentId}`));
  expect.soft(absentIds, 'control absence listed today').toContain(`${today}:${e.studentId}`);
  expect.soft(absentIds.filter((k: string) => k.endsWith(`:${a.studentId}`)), 'the student on leave is never listed absent').toEqual([]);
  await sp.goto('/');
  await sp.waitForTimeout(3_000);
  await shot(sp, 'ac6-home-dashboard-absences');

  // AC6: teachers cannot overwrite approved leave or set Leave by hand.
  const fresh = await L.todayRegister(w.owner.api, w.playGroup.sectionId);
  const resubmit = await w.owner.api.post('attendance-register/submit', {
    data: { sectionId: w.playGroup.sectionId, registerDate: today, sitting: 0, expectedVersion: fresh.version,
      marks: (fresh.students as any[]).map((s) => ({ studentId: s.studentId, status: s.studentId === a.studentId ? L.MARK.Absent : L.MARK.Absent })) },
  });
  const resubmitBody = await resubmit.text();
  const afterResubmit = await L.attendanceRows(a.studentId, today, today);
  const stale = await w.owner.api.post('attendance-register/submit', {
    data: { sectionId: w.playGroup.sectionId, registerDate: today, sitting: 0, expectedVersion: versionBefore,
      marks: (fresh.students as any[]).map((s) => ({ studentId: s.studentId, status: L.MARK.Present })) },
  });
  const correctLeave = await w.owner.api.post('attendance-register/correct', {
    data: { sectionId: w.playGroup.sectionId, studentId: a.studentId, registerDate: d2, sitting: 0, expectedStatus: L.MARK.Leave, status: L.MARK.Present, reason: 'QA559 overwrite leave' },
  });
  const correctToLeave = await w.owner.api.post('attendance-register/correct', {
    data: { sectionId: w.playGroup.sectionId, studentId: e.studentId, registerDate: d3, sitting: 0, expectedStatus: L.MARK.Absent, status: L.MARK.Leave, reason: 'QA559 hand leave' },
  });
  const handLeaveSubmit = await submitRegister(w.playGroup.sectionId, d1, [{ studentId: e.studentId, status: L.MARK.Leave }]);
  const probes = {
    resubmit: { status: resubmit.status(), body: resubmitBody.slice(0, 300), leaveRowAfter: afterResubmit },
    staleResubmit: { status: stale.status(), body: (await stale.text()).slice(0, 300) },
    correctLeaveToPresent: { status: correctLeave.status(), body: (await correctLeave.text()).slice(0, 300) },
    correctAbsentToLeave: { status: correctToLeave.status(), body: (await correctToLeave.text()).slice(0, 300) },
    submitLeaveByHand: { status: handLeaveSubmit.status(), body: (await handLeaveSubmit.text()).slice(0, 300) },
  };
  L.saveEvidence('ac6-teacher-overwrite-probes.json', probes);
  expect.soft(resubmit.status(), 'a register resubmit is accepted for everyone else').toBe(200);
  expect.soft(afterResubmit.map((r) => r.status), 'approved leave stays L whatever the roll call sent').toEqual([L.MARK.Leave]);
  expect.soft(stale.status(), 'a stale register version is refused').toBe(409);
  expect.soft(correctLeave.status(), 'correcting approved leave is refused').toBe(400);
  expect.soft(probes.correctLeaveToPresent.body).toContain('approved leave');
  expect.soft(correctToLeave.status(), 'setting Leave by correction is refused').toBe(400);
  expect.soft(probes.correctAbsentToLeave.body).toContain('Leave is marked only by an approved leave application');
  expect.soft(handLeaveSubmit.status(), 'submitting Leave on a register is refused').toBe(400);
  for (const p of Object.values(probes)) expect(p.status, 'never a 5xx').toBeLessThan(500);

  // CSV export carries L and the P-only total.
  const csv = await w.owner.api.post('attendance-register/month/export', { data: { sectionId: w.playGroup.sectionId, month: L.monthStart(today), format: 1, scope: 0 } });
  const csvText = await csv.text();
  L.saveEvidence('ac6-month-export.csv', csvText);
  expect.soft(csv.status()).toBe(200);
  const line = csvText.split('\n').find((l) => l.includes(a.name));
  expect.soft(line ?? '', 'export row has L').toMatch(/(^|,)"?L"?(,|$)/);
});

test('AC4 (9th): approving a range from today into future days writes L for each working day; the register shows L today and hides the future; the today register keeps the student out of the roll call', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const b = await L.linkedChild(w, w.ninth, 'Ninleave');
  const peer = await L.linkedChild(w, w.ninth, 'Ninpeer');
  const to = L.workingDays(L.addDays(today, 1), L.addDays(today, 6))[1]; // the 2nd working day after today
  const res = await L.submitLeave(w.parent, b, today, to, 'QA559 family travel');
  expect(res.status, res.body).toBe(201);
  const row = await L.waitSchoolRow(w.owner.api, b.studentId);
  expect(row.schoolDays).toBe(L.workingDays(today, to).length);
  const sp = await approveInUi(browser, b.name);

  const rows = await L.attendanceRows(b.studentId, today, to);
  L.saveEvidence('ac4-9th-attendance-rows.json', rows);
  expect(rows.map((r) => r.date)).toEqual(L.workingDays(today, to));
  expect(new Set(rows.map((r) => r.status))).toEqual(new Set([L.MARK.Leave]));
  const month = await L.monthRegister(w.owner.api, w.ninth.sectionId, L.monthStart(today));
  expect(monthCode(month, b.studentId, dayOf(today))).toBe('L');
  for (const d of L.workingDays(L.addDays(today, 1), to)) {
    if (d.slice(0, 7) === today.slice(0, 7)) expect(monthCode(month, b.studentId, dayOf(d)), `future ${d} hidden`).not.toBe('L');
  }

  // Today register UI: the student on leave shows "On leave" and has no P/A buttons; the teacher submits for the rest.
  const reg = new AttendanceRegisterPage(sp);
  await reg.gotoToday(w.ninth.sectionId);
  await expect(sp.locator(`[data-status-badge="${b.studentId}"][data-on-leave]`)).toHaveText('On leave');
  await expect(sp.getByRole('group', { name: `Status of ${b.name}`, exact: true })).toHaveCount(0);
  await expect(sp.getByRole('group', { name: `Status of ${peer.name}`, exact: true })).toBeVisible();
  await reg.markAbsent(peer.name);
  await shot(sp, 'ac4-today-register-9th-before-submit');
  await reg.openSubmit();
  const summary = await reg.submitDialog.dialog.innerText();
  L.saveEvidence('ac4-9th-submit-dialog.txt', summary);
  await reg.submitDialog.confirm();
  await reg.submitDialog.expectClosed();
  await expect(sp.locator(`[data-status-badge="${b.studentId}"][data-on-leave]`)).toHaveText('On leave');
  await shot(sp, 'ac4-today-register-9th-submitted');
  const records = await L.attendanceRows(b.studentId, today, today);
  expect(records.map((r) => r.status), 'still Leave after the teacher submitted').toEqual([L.MARK.Leave]);
  const month2 = await L.monthRegister(w.owner.api, w.ninth.sectionId, L.monthStart(today));
  expect(monthCode(month2, peer.studentId, dayOf(today))).toBe('A');
  expect(monthCode(month2, b.studentId, dayOf(today))).toBe('L');
  await reg.gotoMonth(w.ninth.sectionId, today);
  expect(await reg.month.code(b.name, dayOf(today))).toBe('L');
  await reg.month.row(b.name).locator(`td[data-day="${dayOf(today)}"]`).scrollIntoViewIfNeeded();
  await reg.month.region.screenshot({ path: path.join(L.EVIDENCE_DIR, 'ac4-month-register-9th-L.png') });
});

test('AC5: a Pending (Play Group) and a Rejected (9th) application write no attendance and no L', async ({ browser }) => {
  const c = await L.linkedChild(w, w.playGroup, 'Pgpending');
  const d = await L.linkedChild(w, w.ninth, 'Ninrejected');
  const from = d1;
  expect((await L.submitLeave(w.parent, c, from, today, 'QA559 pending only')).status).toBe(201);
  expect((await L.submitLeave(w.parent, d, from, today, 'QA559 to be rejected')).status).toBe(201);
  await L.waitSchoolRow(w.owner.api, c.studentId);
  const rowD = await L.waitSchoolRow(w.owner.api, d.studentId);
  const sp = await schoolPage(browser);
  const sl = new SchoolLeavesPage(sp);
  await sl.goto();
  await sl.openReject(d.name);
  await sl.rejectReason.fill('QA559 not approved');
  await sl.confirmReject.click();
  await expect(sl.row(d.name)).toHaveCount(0);
  await expect(sl.row(c.name).locator('[data-leave-status]')).toHaveText('Pending');
  await shot(sp, 'ac5-school-pending-and-rejected');
  expect((await L.schoolLeaves(w.owner.api, 'Rejected')).items.some((r) => r.id === rowD.id)).toBe(true);

  expect(await L.attendanceRows(c.studentId, from, today), 'pending: no attendance rows').toEqual([]);
  expect(await L.attendanceRows(d.studentId, from, today), 'rejected: no attendance rows').toEqual([]);
  for (const [sectionId, id] of [[w.playGroup.sectionId, c.studentId], [w.ninth.sectionId, d.studentId]] as const) {
    const month = await L.monthRegister(w.owner.api, sectionId, L.monthStart(today));
    for (const day of L.workingDays(from, today)) if (day.slice(0, 7) === today.slice(0, 7)) expect(monthCode(month, id, dayOf(day))).not.toBe('L');
    const reg = await L.todayRegister(w.owner.api, sectionId);
    expect((reg.students as any[]).find((s) => s.studentId === id)?.status, 'not Leave on today register').not.toBe(L.MARK.Leave);
  }
  const reg = new AttendanceRegisterPage(sp);
  await reg.gotoToday(w.ninth.sectionId);
  await expect(sp.locator(`[data-status-badge="${d.studentId}"][data-on-leave]`)).toHaveCount(0);
  await shot(sp, 'ac5-today-register-9th-rejected-not-on-leave');
});
