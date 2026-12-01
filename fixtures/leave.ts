/**
 * PR 559 Leave Management (ClickUp z94x8ebrbh) helpers for the LOCAL branch-testing stack.
 *
 *  - seedLeaveSchool():  throwaway campus owner + session + a "Play Group" class (grade K) and a "9th" class (grade 9),
 *                        plus one throwaway family parent. Cached in QA_SEED_DIR per spec tag when QA_PR559_REUSE=1
 *                        (dev iteration only: a fresh run seeds a fresh tenant).
 *  - linkedChild():       quick-adds a student into a class with the parent's mobile, then invite -> redeem -> accept,
 *                        so each test gets a child with no earlier leave history (no overlap with reruns).
 *  - family / school leave API wrappers, worker-lag polling, Postgres reads for attendance rows.
 *
 * No secrets are printed. The cache file holds throwaway credentials and is written mode 0600 under QA_SEED_DIR (0700).
 */
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import path from 'node:path';
import { expect, type APIRequestContext } from '@playwright/test';
import { newCampusOwner, cacheOwner, ownerFromCache, type CampusOwner, type CachedOwner } from './campus-owner';
import { createFamilyParent, callFamilyApi, loginFamilyApi, workerLogLines, waitUntilInviteProjected, type FreshParent } from './devenv';
import { ok, sql } from './fees';

export const EVIDENCE_DIR = process.env.QA_EVIDENCE_DIR ?? path.join(__dirname, '..', 'test-results', 'evidence');
export const SEED_DIR = process.env.QA_SEED_DIR ?? path.resolve(EVIDENCE_DIR, '..', 'seed');
export const FAMILY_URL = process.env.QA_FAMILY_URL ?? 'https://localhost:7100';
export const IGNORE_HTTPS = (process.env.QA_IGNORE_HTTPS_ERRORS ?? 'false').toLowerCase() === 'true';

// ── Dates: the school's operational calendar (PKT; Sunday is the only non-working day) ───────

const PKT_OFFSET_MS = 5 * 3600_000;
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const todayPkt = () => iso(new Date(Date.now() + PKT_OFFSET_MS));
export const addDays = (isoDate: string, days: number) => iso(new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000));
export const isSunday = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay() === 0;
export const monthStart = (isoDate: string) => `${isoDate.slice(0, 7)}-01`;
/** dd/MM/yyyy, the FamilyApp DateInput format. */
export const ddmmyyyy = (isoDate: string) => `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;
/** "30 Nov 2026" — FamilyApp Leaves list / LeaveText.Dates day format. */
export function dayText(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return `${d.getUTCDate()} ${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })} ${d.getUTCFullYear()}`;
}
/** Working days (Mon–Sat) in [from, to]. */
export function workingDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!isSunday(d)) out.push(d);
  return out;
}
/** The n-th working day before today (n = 1 is the previous working day). */
export function pastWorkingDay(n: number): string {
  let d = todayPkt();
  for (let found = 0; found < n; ) {
    d = addDays(d, -1);
    if (!isSunday(d)) found++;
  }
  return d;
}

// ── Status enums as the API sends them (numbers) ─────────────────────────────────────────────

export const STATUS = { Pending: 0, Approved: 1, Rejected: 2 } as const;
export const MARK = { Present: 0, Absent: 1, Leave: 2 } as const;

// ── Seed ─────────────────────────────────────────────────────────────────────────────────────

export interface SeededClass { id: string; className: string; grade: string; sectionId: string; sectionName: string }
export interface LeaveSchool {
  owner: CampusOwner;
  parent: FreshParent;
  playGroup: SeededClass;
  ninth: SeededClass;
  /** Term 1 of the 2026-2027 session (for a datesheet). Absent on a cache written before cycle 2. */
  term1Id?: string;
}

interface CachedSchool {
  runId?: string;
  owner: CachedOwner;
  parent: { email: string; phone: string; password: string };
  playGroup: SeededClass;
  ninth: SeededClass;
  term1Id?: string;
}

export const letters = (n: number) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz'[randomInt(26)]).join('');
export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function createSession(owner: CampusOwner): Promise<string | undefined> {
  // The current academic session (Sep–Jun) so today's register is open and the attendance summary has a window.
  const session = await ok(await owner.api.post('sessions/create', {
    data: {
      sessionName: '2026-2027', startDate: '2026-09-01', endDate: '2027-06-30',
      terms: [
        { termName: 'Term 1', termStartDate: '2026-09-01', termEndDate: '2026-12-31', passingCriteria: 40 },
        { termName: 'Term 2', termStartDate: '2027-01-01', termEndDate: '2027-06-30', passingCriteria: 40 },
      ],
    },
  }), 'sessions/create');
  return session?.terms?.[0]?.id ?? session?.Terms?.[0]?.Id;
}

export async function createClass(owner: CampusOwner, className: string, grade: string): Promise<SeededClass> {
  const created = await ok(await owner.api.post('classes/create', {
    data: { className, grade, sections: [{ sectionName: 'A', size: 40 }], subjects: null },
  }), `classes/create ${className} (${grade})`);
  const sections = await ok(await owner.api.get('attendance-register/sections'), 'attendance-register/sections');
  const s = (sections as Array<{ sectionId: string; sectionName: string; classId: string }>).find((x) => x.classId === created.id);
  expect(s, `section of ${className}: ${JSON.stringify(sections).slice(0, 400)}`).toBeTruthy();
  return { id: created.id, className, grade, sectionId: s!.sectionId, sectionName: s!.sectionName };
}

/** Owner + session + Play Group (K) + 9th (9) + one parent. ~4 OTP-limited AuthApp calls on a fresh seed. */
export async function seedLeaveSchool(tag: string): Promise<LeaveSchool> {
  mkdirSync(SEED_DIR, { recursive: true, mode: 0o700 });
  try { chmodSync(SEED_DIR, 0o700); } catch { /* not ours */ }
  const file = path.join(SEED_DIR, `pr559-${tag}.json`);
  // Reused when a failed test restarts the worker in the same `playwright test` run (QA_PAYROLL_RUN is set once per
  // invocation by playwright.config.ts), so a bug-repro failure does not cost a second owner's OTP calls. Dev iteration:
  // QA_PR559_REUSE=1 (or a .qa/pr559-reuse marker file) reuses the cached tenant across runs too.
  const runId = process.env.QA_PAYROLL_RUN ?? '';
  const reuseAcrossRuns = process.env.QA_PR559_REUSE === '1' || existsSync(path.join(__dirname, '..', '.qa', 'pr559-reuse'));
  const cachedRun = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as CachedSchool).runId : undefined;
  if (existsSync(file) && (reuseAcrossRuns || (runId && cachedRun === runId))) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as CachedSchool;
    const owner = await ownerFromCache(c.owner);
    await owner.refreshToken();
    const parent = await loginFamilyApi(c.parent.email, c.parent.password);
    return { owner, parent: { ...parent, phone: c.parent.phone, email: c.parent.email }, playGroup: c.playGroup, ninth: c.ninth, term1Id: c.term1Id };
  }
  const owner = await newCampusOwner(`pr559-${tag}`);
  const term1Id = await createSession(owner);
  const playGroup = await createClass(owner, 'Play Group', 'K');
  const ninth = await createClass(owner, '9th', '9');
  const parent = await createFamilyParent();
  const cached: CachedSchool = {
    runId,
    owner: cacheOwner(owner),
    parent: { email: parent.email, phone: parent.phone, password: parent.password },
    playGroup, ninth, term1Id,
  };
  writeFileSync(file, JSON.stringify(cached), { mode: 0o600 });
  return { owner, parent, playGroup, ninth, term1Id };
}

/** A second school (another owner) for the "child at two schools" case. ~2 OTP-limited calls. */
export async function seedSecondSchool(tag: string): Promise<{ owner: CampusOwner; cls: SeededClass }> {
  const owner = await newCampusOwner(`pr559-${tag}`);
  await createSession(owner);
  const cls = await createClass(owner, '9th', '9');
  return { owner, cls };
}

// ── Students and family links ────────────────────────────────────────────────────────────────

export interface LinkedChild { studentId: string; name: string; learnerId: string; enrollmentId: string; classLabel: string; schoolName: string }

export async function quickAdd(owner: CampusOwner, cls: SeededClass, fullName: string, mobile: string, admissionDate = '2026-09-01'): Promise<string> {
  const admissionId = `L559-${Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('')}`;
  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    res = await owner.api.post('students/quick-add', {
      data: {
        fullName, admissionId, fatherName: 'Qafather Leave', mobileNumber: mobile, classId: cls.id,
        // DOB well inside the product's limits (Umair rule): a 2019 child for Play Group, 2011 for 9th.
        admissionDate, dateOfBirth: cls.grade === 'K' ? '2022-03-10T00:00:00Z' : '2011-03-10T00:00:00Z', gender: 0,
      },
    });
    if (res.status() !== 500) break;
  }
  const body = await ok(res!, `quick-add ${fullName}`);
  return body.id as string;
}

export async function familyChildren(parent: FreshParent): Promise<any[]> {
  const res = await callFamilyApi(parent, 'GET', '/family/children');
  expect(res.status, `GET /family/children: ${res.body.slice(0, 300)}`).toBe(200);
  return JSON.parse(res.body);
}

/**
 * invite -> redeem -> accept (childId null = new child, or an existing learner id = same child at another school).
 * Returns the redeem preview (school, first name, classSectionLabel …) that the /join page shows.
 */
export async function linkStudent(owner: CampusOwner, parent: FreshParent, studentId: string, existingLearnerId: string | null = null): Promise<any> {
  // Copy-only code: a trial campus is not entitled to WhatsApp sends (409 otherwise).
  const sent = await ok(await owner.api.post(`students/${studentId}/parent-family/invite`, { data: { sendWhatsApp: false } }), `invite ${studentId}`);
  expect(sent.code, `invite code for ${studentId}`).toBeTruthy();
  // A redeem before the worker projected the invite is a 404 "miss", and misses count toward the parent's daily cap
  // (MaxCodeAttemptsPerDay = 20). Wait for the projection first, then redeem with long gaps.
  try {
    await waitUntilInviteProjected(studentId, 60_000);
  } catch {
    await new Promise((r) => setTimeout(r, 12_000));
  }
  let redeem = { status: 0, body: '' };
  for (let attempt = 1; attempt <= 3; attempt++) {
    redeem = await callFamilyApi(parent, 'POST', '/family/link-invites/redeem', { code: sent.code });
    if (redeem.status === 200 || redeem.status === 429) break;
    await new Promise((r) => setTimeout(r, 12_000));
  }
  expect(redeem.status, `redeem: ${redeem.body.slice(0, 300)}`).toBe(200);
  const inviteId = JSON.parse(redeem.body).inviteId as string;
  const accept = await callFamilyApi(parent, 'POST', `/family/link-invites/${inviteId}/accept`, { childId: existingLearnerId, token: sent.code });
  expect(accept.status, `accept: ${accept.body.slice(0, 300)}`).toBe(200);
  await expect(async () => {
    const status = await ok(await owner.api.get(`students/${studentId}/parent-family`), `link status ${studentId}`);
    expect(status.status, JSON.stringify(status)).toBe('Linked');
  }).toPass({ timeout: 60_000, intervals: [2_000] });
  return JSON.parse(redeem.body);
}

/** Waits until the family plane lists the child at this school (projection) and returns its ids and ClassLabel. */
export async function waitForChildAtSchool(parent: FreshParent, name: string, schoolName: string, timeout = 90_000): Promise<LinkedChild> {
  let found: LinkedChild | undefined;
  await expect(async () => {
    const children = await familyChildren(parent);
    const child = children.find((c) => String(c.name ?? '').toLowerCase() === name.toLowerCase());
    expect(child, `child ${name} on /family/children: ${JSON.stringify(children).slice(0, 600)}`).toBeTruthy();
    // The family plane names the school "<school> - <campus>".
    const school = (child.schools ?? []).find((s: any) => s.schoolName === schoolName || String(s.schoolName).startsWith(`${schoolName} - `));
    expect(school, `school ${schoolName} for ${name}: ${JSON.stringify(child).slice(0, 600)}`).toBeTruthy();
    expect(school.classLabel ?? '', `classLabel projected for ${name}`).not.toBe('');
    found = { studentId: '', name: child.name, learnerId: child.learnerId, enrollmentId: school.enrollmentId, classLabel: school.classLabel, schoolName: school.schoolName };
  }).toPass({ timeout, intervals: [2_000] });
  return found!;
}

/** A fresh student in `cls` linked to the parent. Unique name so each test has no earlier leave. */
export async function linkedChild(world: Pick<LeaveSchool, 'owner' | 'parent'>, cls: SeededClass, firstName: string): Promise<LinkedChild & { invitePreview: any }> {
  const name = `${titleCase(firstName)} ${titleCase(letters(6))}`;
  const studentId = await quickAdd(world.owner, cls, name, world.parent.phone);
  const invitePreview = await linkStudent(world.owner, world.parent, studentId);
  const child = await waitForChildAtSchool(world.parent, name, world.owner.schoolName);
  return { ...child, studentId, invitePreview };
}

// ── Family leave API ─────────────────────────────────────────────────────────────────────────

export interface FamilyLeaveItem {
  requestId: string; childId: string; enrollmentId: string; childName: string; schoolName: string;
  fromDate: string; toDate: string; reason: string; status: number; rejectionReason: string | null;
}

export async function submitLeave(parent: FreshParent, child: { learnerId: string; enrollmentId: string }, from: string, to: string, reason: string) {
  return callFamilyApi(parent, 'POST', '/family/leaves', { childId: child.learnerId, enrollmentId: child.enrollmentId, fromDate: from, toDate: to, reason });
}

export async function familyLeaves(parent: FreshParent): Promise<FamilyLeaveItem[]> {
  const res = await callFamilyApi(parent, 'GET', '/family/leaves');
  expect(res.status, `GET /family/leaves: ${res.body.slice(0, 300)}`).toBe(200);
  return JSON.parse(res.body).items as FamilyLeaveItem[];
}

/** Waits for the worker to mirror the school's decision onto the parent's request. */
export async function waitFamilyStatus(parent: FreshParent, requestId: string, status: number, timeout = 90_000): Promise<FamilyLeaveItem> {
  let item: FamilyLeaveItem | undefined;
  await expect(async () => {
    item = (await familyLeaves(parent)).find((r) => r.requestId === requestId);
    expect(item?.status, `family request ${requestId} status`).toBe(status);
  }).toPass({ timeout, intervals: [2_000] });
  return item!;
}

// ── School leave API ─────────────────────────────────────────────────────────────────────────

export interface SchoolLeaveRow {
  id: string; studentId: string; studentName: string; rollNo: string | null; classSectionLabel: string | null;
  fromDate: string; toDate: string; schoolDays: number; reason: string; status: number; rejectionReason: string | null; version: number;
}

export async function schoolLeaves(api: APIRequestContext, status?: 'Pending' | 'Approved' | 'Rejected'): Promise<{ items: SchoolLeaveRow[]; totalCount: number }> {
  const params: Record<string, string> = { page: '1', pageSize: '100' };
  if (status) params.status = status;
  const res = await api.get('leaves/paged', { params });
  const text = await res.text();
  expect(res.status(), `GET /leaves/paged ${status ?? ''}: ${text.slice(0, 300)}`).toBe(200);
  const body = JSON.parse(text);
  return { items: body.items ?? body.Items ?? [], totalCount: body.totalCount ?? body.TotalCount ?? body.total ?? 0 };
}

/** Waits for the worker to record the parent's request as a school application (by student). */
export async function waitSchoolRow(api: APIRequestContext, studentId: string, predicate: (r: SchoolLeaveRow) => boolean = () => true, timeout = 90_000): Promise<SchoolLeaveRow> {
  let row: SchoolLeaveRow | undefined;
  await expect(async () => {
    row = (await schoolLeaves(api)).items.find((r) => r.studentId === studentId && predicate(r));
    expect(row, `school leave row for student ${studentId}`).toBeTruthy();
  }).toPass({ timeout, intervals: [2_000] });
  return row!;
}

export async function badges(api: APIRequestContext): Promise<{ pendingLeaveApplications: number }> {
  return ok(await api.get('modules/badges'), 'GET /modules/badges');
}

// ── Attendance reads ─────────────────────────────────────────────────────────────────────────

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;

const STATUS_BY_NAME: Record<string, number> = { Present: 0, Absent: 1, Leave: 2 };

/**
 * AttendanceRecords for a student in [from, to]. The columns are stored as names ("Leave", "Leave application");
 * status is mapped to 0 P / 1 A / 2 L, and source to 1 when it is the leave application (0 = Teacher).
 */
export async function attendanceRows(studentId: string, from: string, to: string): Promise<Array<{ date: string; sitting: string; status: number; source: number }>> {
  // One concatenated column, so the result does not depend on psql's field separator.
  const rows = await sql(`select to_char("RegisterDate", 'YYYY-MM-DD') || '~' || "Sitting"::text || '~' || "Status"::text || '~' || "Source"::text
    from "AttendanceRecords" where "StudentId" = ${lit(studentId)} and "RegisterDate" between ${lit(from)} and ${lit(to)} order by 1`);
  return rows.map(([line]) => {
    const [date, sitting, status, source] = line.split('~');
    return { date, sitting, status: STATUS_BY_NAME[status] ?? Number(status), source: /leave/i.test(source) || source === '1' ? 1 : 0 };
  });
}

export async function monthRegister(api: APIRequestContext, sectionId: string, month: string): Promise<any> {
  return ok(await api.get('attendance-register/month', { params: { sectionId, month } }), `GET month ${sectionId} ${month}`);
}

export async function todayRegister(api: APIRequestContext, sectionId: string, date?: string): Promise<any> {
  return ok(await api.get('attendance-register/today', { params: date ? { sectionId, date } : { sectionId } }), `GET register ${sectionId} ${date ?? 'today'}`);
}

/** Worker log lines since a marker, for spotting unhandled exceptions in the leave consumers. */
export async function leaveWorkerErrors(sinceLineCount: number): Promise<string[]> {
  const lines = await workerLogLines(/./);
  return lines.slice(sinceLineCount).filter((l) => /(fail|Exception|error)/i.test(l) && /(Leave|leave)/.test(l));
}

export async function workerLogLength(): Promise<number> {
  try { return (await workerLogLines(/./)).length; } catch { return 0; }
}

/** Records every HTTP 5xx the page receives (HTTP 500 watch on submit, list, decide, badges, register). */
export function watch5xx(page: import('@playwright/test').Page, sink: string[]) {
  page.on('response', (res) => {
    if (res.status() >= 500) sink.push(`${res.request().method()} ${res.url()} -> ${res.status()}`);
  });
}

/** Records every WebSocket the page opens (no SignalR / live push in this slice). */
export function watchSockets(page: import('@playwright/test').Page, sink: string[]) {
  page.on('websocket', (ws) => sink.push(ws.url()));
}

export function saveEvidence(name: string, data: unknown) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(path.join(EVIDENCE_DIR, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}
