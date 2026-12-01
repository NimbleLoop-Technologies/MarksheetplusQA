/**
 * PR 586 (exam paper builder hotfixes) shared setup: a throwaway campus owner with a session (two terms) and two class
 * shapes — Play Group under grade K and 9th under grade 9 — plus helpers for papers, parts, questions, the details
 * drawer, the question editor, preview/print capture and an HTTP 500 / page-error watch.
 *
 * Local stack only (QA_BASE_URL, QA_AUTH_URL, QA_REST_API_URL from the cycle wrappers). One owner per spec file (beforeAll).
 */
import { expect, type Browser, type Page, type Locator, type APIResponse } from '@playwright/test';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { newCampusOwner, cacheOwner, type CampusOwner } from '../../fixtures/campus-owner';
import { signInToWebApp } from '../../pages/fees/AccountOffice';

export const EV = process.env.QA_EVIDENCE_DIR ?? path.join(__dirname, '..', '..', 'test-results', 'evidence');
const SEED_DIR = process.env.QA_SEED_DIR ?? path.resolve(EV, '..', 'seed');
const ignoreHTTPSErrors = (process.env.QA_IGNORE_HTTPS_ERRORS ?? 'false').toLowerCase() === 'true';
const WEB = process.env.QA_BASE_URL ?? 'https://localhost:7236';

export async function ok(res: APIResponse, what: string): Promise<any> {
  const body = await res.text();
  expect(res.status(), `${what}: HTTP ${res.status()} ${body.slice(0, 600)}`).toBeLessThan(300);
  return body ? JSON.parse(body) : null;
}

export interface ClassShape { id: string; label: string; subjectId: string; subjectName: string }
export interface Tenant {
  owner: CampusOwner;
  sessionId: string;
  terms: { id: string; name: string }[];
  playGroup: ClassShape;
  ninth: ClassShape;
}

/** Throwaway owner + session (Term 1, Term 2) + Play Group (grade K) and 9th (grade 9), each with English, Urdu and Maths. */
export async function setupTenant(label: string): Promise<Tenant> {
  mkdirSync(EV, { recursive: true });
  mkdirSync(SEED_DIR, { recursive: true, mode: 0o700 });
  const owner = await newCampusOwner(label);
  await ok(await owner.api.post('sessions/create', {
    data: {
      sessionName: '2026-2027', startDate: '2026-09-01', endDate: '2027-06-30',
      terms: [
        { termName: 'Term 1', termStartDate: '2026-09-01', termEndDate: '2026-12-31', passingCriteria: 40 },
        { termName: 'Term 2', termStartDate: '2027-01-01', termEndDate: '2027-06-30', passingCriteria: 40 },
      ],
    },
  }), 'sessions/create');
  const subjects = [{ subjectName: 'English' }, { subjectName: 'Urdu' }, { subjectName: 'Maths' }];
  await ok(await owner.api.post('classes/create', {
    data: { className: 'Play Group', grade: 'K', sections: [{ sectionName: 'A', size: 30 }], subjects },
  }), 'class Play Group (K)');
  await ok(await owner.api.post('classes/create', {
    data: { className: '9th', grade: '9', sections: [{ sectionName: 'A', size: 40 }], subjects },
  }), 'class 9th (9)');

  const options = await ok(await owner.api.get('exam-papers/options'), 'GET exam-papers/options');
  writeFileSync(path.join(EV, `options-${label}.json`), JSON.stringify(options, null, 2));
  const session = (options.sessions ?? options.Sessions)[0];
  const classes: any[] = options.classes ?? options.Classes;
  const shape = (name: RegExp, subject: RegExp): ClassShape => {
    const c = classes.find((x) => name.test(x.name));
    expect(c, `class ${name} in exam-papers/options`).toBeTruthy();
    const s = (c.subjects as any[]).find((x) => subject.test(x.name)) ?? c.subjects[0];
    return { id: c.id, label: `${c.name}`, subjectId: s.id, subjectName: s.name };
  };
  const tenant: Tenant = {
    owner,
    sessionId: session.id,
    terms: (session.terms as any[]).map((t) => ({ id: t.id, name: t.name })),
    playGroup: shape(/play group/i, /english/i),
    ninth: shape(/^9th$/i, /english/i),
  };
  const cached = cacheOwner(owner);
  writeFileSync(path.join(SEED_DIR, `seed-${label}.json`), JSON.stringify({
    email: cached.email, phone: cached.phone, tenantId: cached.tenantId, password: cached.password,
    sessionId: tenant.sessionId, terms: tenant.terms, playGroup: tenant.playGroup, ninth: tenant.ninth,
  }), { mode: 0o600 });
  try { chmodSync(SEED_DIR, 0o700); } catch { /* best effort */ }
  writeFileSync(path.join(EV, `tenant-${label}.json`), JSON.stringify({
    tenantId: owner.tenantId, school: owner.schoolName, sessionId: tenant.sessionId, terms: tenant.terms,
    playGroup: tenant.playGroup, ninth: tenant.ninth,
  }, null, 2));
  return tenant;
}

/** A desktop page signed in as the tenant owner, with the 500/page-error watch and the PDF-HTML capture installed. */
export async function ownerPage(browser: Browser, tenant: Tenant, extra: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const ctx = await browser.newContext({
    ignoreHTTPSErrors, baseURL: WEB, viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Karachi',
    acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'], ...extra,
  });
  await ctx.addInitScript(PDF_CAPTURE);
  const page = await ctx.newPage();
  watchErrors(page);
  await signInToWebApp(page, tenant.owner.credentials());
  return page;
}

// ── HTTP 500 / unhandled exception watch ──────────────────────────────────────────────────────────────────────────────
export interface ErrorLog { serverErrors: string[]; pageErrors: string[]; consoleErrors: string[] }
const LOGS = new WeakMap<Page, ErrorLog>();

export function watchErrors(page: Page): ErrorLog {
  const log: ErrorLog = { serverErrors: [], pageErrors: [], consoleErrors: [] };
  LOGS.set(page, log);
  page.on('response', (r) => {
    if (r.status() >= 500) log.serverErrors.push(`${r.request().method()} ${new URL(r.url()).pathname} -> ${r.status()}`);
  });
  page.on('pageerror', (e) => {
    const m = String(e.message);
    // Local stack only: the self-signed dev certificate stops the service worker registering. Not product behaviour.
    if (/Failed to register a ServiceWorker.*SSL certificate/i.test(m)) return;
    log.pageErrors.push(m.slice(0, 400));
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Blazor's unhandled exception banner logs "Unhandled exception rendering component" / "crit:" through console.error.
    if (/unhandled|exception|crit|error/i.test(t)) log.consoleErrors.push(t.slice(0, 400));
  });
  return log;
}

export const errorsOf = (page: Page): ErrorLog => LOGS.get(page) ?? { serverErrors: [], pageErrors: [], consoleErrors: [] };

/** No HTTP 5xx, no unhandled page exception, no Blazor error UI. */
export async function expectNoServerErrors(page: Page, where: string) {
  const log = errorsOf(page);
  const blazorError = await page.locator('#blazor-error-ui').isVisible().catch(() => false);
  const unhandled = log.consoleErrors.filter((t) => /Unhandled exception|crit:/i.test(t));
  expect.soft({ where, serverErrors: log.serverErrors, pageErrors: log.pageErrors, unhandled, blazorError })
    .toEqual({ where, serverErrors: [], pageErrors: [], unhandled: [], blazorError: false });
}

// ── Evidence ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function shot(page: Page, name: string, fullPage = false) {
  mkdirSync(EV, { recursive: true });
  await page.screenshot({ path: path.join(EV, `${name}.png`), fullPage });
}

export function saveEvidence(name: string, data: unknown) {
  mkdirSync(EV, { recursive: true });
  writeFileSync(path.join(EV, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}

// ── Papers through the API (setup only; the ACs are exercised in the UI) ─────────────────────────────────────────────
export interface PaperSpec { title: string; cls: ClassShape; termIndex?: number; totalMarks?: number; duration?: number; examDate?: string; code?: string; language?: 'en' | 'ur' }

export async function createPaperApi(t: Tenant, p: PaperSpec): Promise<string> {
  const body = await ok(await t.owner.api.post('exam-papers', {
    data: {
      title: p.title, paperCode: p.code ?? null, sessionId: t.sessionId, termId: t.terms[p.termIndex ?? 0].id,
      classId: p.cls.id, subjectId: p.cls.subjectId, datesheetEntryId: null, examDate: p.examDate ?? '2026-12-14T00:00:00',
      durationMinutes: p.duration ?? 60, totalMarks: p.totalMarks ?? 20, primaryLanguageCode: p.language ?? 'en',
      enabledLanguageCodesJson: '["en"]', instructionsJson: '[]',
    },
  }), `POST exam-papers ${p.title}`);
  return body.id as string;
}

export async function addPartApi(t: Tenant, paperId: string, name: string, totalMarks: number): Promise<string> {
  const body = await ok(await t.owner.api.post(`exam-papers/${paperId}/parts`, {
    data: { name, durationMinutes: null, totalMarks, startOnNewPage: false },
  }), `POST part ${name}`);
  return body.id as string;
}

/** A short-answer question in the shape the editor saves (contentJson paragraph + modelAnswer). Setup only. */
export async function addQuestionApi(t: Tenant, paperId: string, partId: string, text: string, marks: number, dir: 'ltr' | 'rtl' = 'ltr'): Promise<string> {
  const lang = dir === 'rtl' ? 'ur' : 'en';
  const body = await ok(await t.owner.api.post(`exam-papers/${paperId}/parts/${partId}/questions`, {
    data: {
      questionType: 'ShortAnswer', marks, isRequired: true, answerSpaceLines: 3,
      contentJson: JSON.stringify([{ text, type: 'paragraph', language: lang, direction: dir }]),
      answerDefinitionJson: JSON.stringify({ text: 'QA model answer', type: 'modelAnswer' }),
      markingSchemeJson: '{}', topic: null, difficulty: 'Medium',
    },
  }), `POST question ${text}`);
  return body.id as string;
}

export async function getPaperApi(t: Tenant, paperId: string): Promise<any> {
  return ok(await t.owner.api.get(`exam-papers/${paperId}`), `GET exam-papers/${paperId}`);
}

/** Every question of a paper as { part, seq, marks, text } (text = the stored paragraph). */
export function questionsOf(paper: any): { part: string; seq: number; marks: number; text: string; type: string }[] {
  const out: { part: string; seq: number; marks: number; text: string; type: string }[] = [];
  for (const part of paper.parts ?? []) {
    for (const q of part.questions ?? []) {
      let text = '';
      try {
        const content = JSON.parse(q.contentJson ?? '{}');
        const items: any[] = Array.isArray(content) ? content : content.content ?? content.blocks ?? [];
        text = items.find((b) => b.type === 'paragraph')?.text ?? '';
      } catch { /* not JSON */ }
      out.push({ part: part.name, seq: q.sequence, marks: Number(q.marks), text, type: q.questionType });
    }
  }
  return out;
}

// ── Builder UI ────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function openBuilder(page: Page, paperId: string) {
  await page.goto(`/exams/papers/${paperId}`);
  await expect(page.locator('[data-action="copy-paper"]').first()).toBeVisible({ timeout: 60_000 });
}

/** The builder's "Paper details" step link (Part 1). */
export const detailsStep = (page: Page): Locator =>
  page.getByRole('link', { name: /Paper details/i }).first();

export const editDrawer = (page: Page): Locator => page.locator('#edit-exam-paper-drawer');

/** Part 2 -> Part 1: click the Paper details step and wait for the edit drawer's form. */
export async function backToDetails(page: Page): Promise<Locator> {
  await detailsStep(page).click();
  await expect(page).toHaveURL(/[?&]view=details/);
  const drawer = editDrawer(page);
  await expect(drawer.locator('#paper-title')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(700); // the slide-in, so screenshots show the whole drawer
  return drawer;
}

// ── C1 (CU-z94x8efn8g): a drawer opened on the render that first drew it ──────────────────────────────────────────────
/** Every dialog that is :modal, with whether it is actually showing. A closed / display:none :modal dialog makes the page inert. */
export async function dialogState(page: Page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('dialog')).map((d) => ({
    id: d.id, open: d.open, modal: d.matches(':modal'), display: getComputedStyle(d).display,
  })).filter((d) => d.open || d.modal));
}

/** No :modal dialog that is hidden; and `target` passes Playwright's hit-target check (an inert page fails: <html> intercepts). */
export async function expectPageTakesClicks(page: Page, target: Locator, where: string) {
  const ghosts = (await dialogState(page)).filter((d) => d.modal && (!d.open || d.display === 'none'));
  expect(ghosts, `${where}: no hidden dialog left modal over the page`).toEqual([]);
  await target.click({ trial: true, timeout: 5000 });
}

/**
 * C1: a fresh load of /exams/papers/{id}?view=details, then a reload of it, each open the details drawer prefilled with `title`
 * and the drawer takes a real click; Cancel closes it, drops ?view=details, and the builder takes clicks again (the Paper details
 * link reopens the drawer in-app). Returns the probe for evidence.
 */
export async function expectDetailsDeepLinkOpens(page: Page, paperId: string, title: string, tag: string): Promise<Record<string, unknown>> {
  const seen: Record<string, unknown> = {};
  const drawer = editDrawer(page);
  for (const route of ['fresh-load', 'reload'] as const) {
    if (route === 'fresh-load') { await page.goto('/exams'); await page.goto(`/exams/papers/${paperId}?view=details`); }
    else { await expect(page).toHaveURL(/[?&]view=details/); await page.reload(); }
    await expect(drawer.locator('#paper-title'), `${tag} ${route}: details drawer shows`).toBeVisible({ timeout: 30_000 });
    await expect(drawer.locator('#paper-title')).toHaveValue(title, { timeout: 15_000 });
    await page.waitForTimeout(700);
    const dialogs = await dialogState(page);
    // A real click inside the drawer lands (an inert page would time out here).
    await drawer.locator('#paper-title').click({ timeout: 5000 });
    const focus = await activeId(page);
    seen[route] = { url: new URL(page.url()).pathname + new URL(page.url()).search, dialogs, focusAfterClick: focus };
    await shot(page, `c1-retest-${tag}-${route}`);
    expect(dialogs.find((d) => d.id === 'edit-exam-paper-drawer'), `${tag} ${route}: edit drawer open`).toMatchObject({ open: true });
    expect(focus, `${tag} ${route}: click inside the drawer focuses the title`).toBe('paper-title');
  }
  await drawer.locator('#create-paper-cancel').click();
  await expect(drawer.locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/view=details/);
  await expectPageTakesClicks(page, page.locator('[data-action="copy-paper"]:visible').first(), `${tag} after Cancel`);
  // In-app reopen after the deep link (the drawer is long settled now).
  await detailsStep(page).click();
  await expect(drawer.locator('#paper-title')).toBeVisible({ timeout: 30_000 });
  await drawer.locator('#create-paper-cancel').click();
  await expect(drawer.locator('#paper-title')).toBeHidden({ timeout: 15_000 });
  seen.afterCancel = await dialogState(page);
  return seen;
}

/** Picks a day in the paper's DateInput through its calendar (iso = YYYY-MM-DD), navigating months as needed. */
export async function pickExamDate(scope: Locator, page: Page, iso: string) {
  const field = scope.locator('#paper-exam-date-field');
  const input = scope.locator('#paper-exam-date');
  // The input takes typed text in its "dd MMM yyyy" format; fall back to the calendar if typing is refused.
  const d = new Date(`${iso}T00:00:00Z`);
  const typed = `${String(d.getUTCDate()).padStart(2, '0')} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} ${d.getUTCFullYear()}`;
  await input.click();
  await input.fill('');
  await input.pressSequentially(typed, { delay: 20 });
  await input.press('Tab');
  if ((await input.inputValue()).trim() === typed) return;
  await field.locator('[data-date-trigger]').click();
  const panel = page.locator('[data-date-panel]:visible').first();
  for (let i = 0; i < 24 && !(await panel.locator(`time[datetime="${iso}"]`).count()); i++) {
    await panel.getByRole('button', { name: /next month/i }).click();
  }
  await panel.locator(`button:has(time[datetime="${iso}"])`).click();
}

export interface DetailsInput {
  title?: string; code?: string; examDate?: string; session?: RegExp; term?: RegExp; cls?: RegExp; subject?: RegExp;
  totalMarks?: number; duration?: number; rtl?: boolean;
}

async function selectByLabel(select: Locator, label: RegExp) {
  await expect.poll(async () => (await select.locator('option').allInnerTexts()).some((o) => label.test(o)), { timeout: 20_000 }).toBe(true);
  const texts = await select.locator('option').allInnerTexts();
  await select.selectOption({ index: texts.findIndex((o) => label.test(o)) });
}

/** Fills the create / copy / edit paper form inside `scope` (a drawer). Only the given fields are touched. */
export async function fillDetails(scope: Locator, page: Page, d: DetailsInput) {
  if (d.title !== undefined) await scope.locator('#paper-title').fill(d.title);
  if (d.code !== undefined) await scope.locator('#paper-code').fill(d.code);
  if (d.session) await selectByLabel(scope.locator('#paper-session'), d.session);
  if (d.term) await selectByLabel(scope.locator('#paper-term'), d.term);
  if (d.cls) await selectByLabel(scope.locator('#paper-class'), d.cls);
  if (d.subject) await selectByLabel(scope.locator('#paper-subject'), d.subject);
  if (d.totalMarks !== undefined) await scope.locator('#paper-total-marks').fill(String(d.totalMarks));
  if (d.duration !== undefined) await scope.locator('#paper-duration').fill(String(d.duration));
  if (d.examDate) await pickExamDate(scope, page, d.examDate);
  if (d.rtl !== undefined) await scope.locator(d.rtl ? '#paper-direction-rtl' : '#paper-direction-ltr').check();
}

/** The list's Create exam paper drawer -> builder of the new paper. Returns the new paper id. */
export async function createPaperUi(page: Page, d: DetailsInput): Promise<string> {
  await page.goto('/exams/papers');
  const create = page.locator('[data-action="create-paper"]:visible').first();
  await expect(create).toBeVisible({ timeout: 60_000 });
  await create.click();
  const form = page.locator('form#create-exam-paper-form');
  await expect(form.locator('#paper-title')).toBeVisible({ timeout: 30_000 });
  await fillDetails(form, page, { session: /2026-2027/, ...d });
  await page.locator('[data-action="save-paper"]:visible').click();
  await page.waitForURL(/\/exams\/papers\/[0-9a-f-]{36}(\?|$)/, { timeout: 45_000 });
  return new URL(page.url()).pathname.split('/').pop()!;
}

/** The papers list row menu for a paper. */
export async function rowMenuAction(page: Page, paperId: string, action: 'copy-paper' | 'open-paper'): Promise<Locator> {
  const menu = page.locator(`[data-row-menu="${paperId}"]:visible`).first();
  await expect(menu).toBeVisible({ timeout: 60_000 });
  await menu.locator('button[aria-haspopup="menu"]').click();
  const item = menu.locator(`[data-action="${action}"]`);
  await expect(item).toBeVisible({ timeout: 10_000 });
  return item;
}

/** Opens the question editor for a new question in the (first) part. */
export async function openNewQuestion(page: Page): Promise<Locator> {
  await page.locator('[data-action="add-question"]:visible').first().click();
  const drawer = page.locator('#exam-question-drawer');
  await expect(drawer.locator('[data-rich-text="question-text"]')).toBeVisible({ timeout: 30_000 });
  return drawer;
}

/** Opens the editor on an existing question, found by (plain) text through the API for its number. Single-part papers. */
export async function openExistingQuestion(page: Page, t: Tenant, paperId: string, includes: string) {
  const q = questionsOf(await getPaperApi(t, paperId)).find((x) => x.text.replace(/<\/?[biu]>/g, '').includes(includes));
  expect(q, `question with "${includes}"`).toBeTruthy();
  await page.locator(`[data-action="edit-question"][aria-label$=" ${q!.seq}"]`).first().click();
  await expect(page.locator('#exam-question-drawer [data-rich-text="question-text"]')).toBeVisible({ timeout: 30_000 });
}

export const questionEditor = (page: Page): Locator => page.locator('[data-rich-text="question-text"]');

export async function saveQuestion(page: Page) {
  await page.locator('[data-action="save-question"]').click();
  try {
    await expect(page.locator('#exam-question-drawer [data-rich-text="question-text"]')).toBeHidden({ timeout: 30_000 });
  } catch (e) {
    // Keep what the drawer said (validation sentences, alerts) for triage.
    const said = await page.locator('#exam-question-drawer').evaluate((d) => Array.from(d.querySelectorAll('[role="alert"], [data-drawer-error], p[id$="-error"], .text-danger-600, [aria-invalid="true"]'))
      .map((x) => `${x.tagName}#${x.id} ${x.getAttribute('aria-invalid') ?? ''} ${(x as HTMLElement).innerText ?? ''}`.trim())).catch(() => []);
    saveEvidence(`save-question-failed-${Date.now()}.json`, said);
    throw e;
  }
}

/** Question type select + marks + (for answer types) the model answer. The editor opens on Multiple choice. */
export async function setTypeAndMarks(page: Page, type: 'ShortAnswer' | 'MultipleChoice' | 'LongAnswer' | 'ColumnMatching' | 'GroupedQuestions', marks: number) {
  const drawer = page.locator('#exam-question-drawer');
  await drawer.locator('#question-type').selectOption(type);
  await drawer.locator('#question-marks').fill(String(marks));
  if (type === 'ShortAnswer' || type === 'LongAnswer') await drawer.locator('#question-answer').fill('QA model answer');
}

/** A short-answer question with plain text and marks, through the editor. */
export async function addQuestionUi(page: Page, text: string, marks: number) {
  await openNewQuestion(page);
  await setTypeAndMarks(page, 'ShortAnswer', marks);
  await questionEditor(page).click();
  await page.keyboard.type(text);
  await saveQuestion(page);
}

// ── Rich text field (question text) ─────────────────────────────────────────────────────────────────────────────────
/** Selects `word` (its n-th occurrence) inside a contenteditable field; a selectionchange follows, as with a mouse. */
export async function selectWord(page: Page, word: string, fieldId = 'question-text', nth = 0) {
  await page.evaluate(({ w, id, k }) => {
    const ed = document.getElementById(id)!;
    ed.focus();
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      let i = n.nodeValue!.indexOf(w);
      while (i >= 0) {
        if (seen++ === k) {
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length);
          const s = getSelection()!; s.removeAllRanges(); s.addRange(r); return;
        }
        i = n.nodeValue!.indexOf(w, i + 1);
      }
    }
    throw new Error(`"${w}" not in #${id}`);
  }, { w: word, id: fieldId, k: nth });
  await page.waitForTimeout(150);
}

/** A collapsed caret `offset` characters into `word` (or at the end of the field when word is null). */
export async function caretAt(page: Page, word: string | null, offset = 1, fieldId = 'question-text') {
  await page.evaluate(({ w, o, id }) => {
    const ed = document.getElementById(id)!;
    ed.focus();
    const s = getSelection()!;
    if (w === null) { s.selectAllChildren(ed); s.collapseToEnd(); return; }
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.nodeValue!.indexOf(w);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i + o); r.collapse(true); s.removeAllRanges(); s.addRange(r); return; }
    }
    throw new Error(`"${w}" not in #${id}`);
  }, { w: word, o: offset, id: fieldId });
  await page.waitForTimeout(150);
}

export const formatButton = (page: Page, f: 'bold' | 'italic' | 'underline') => page.locator(`[data-rich-text-field="question-text"] [data-format="${f}"]`);

/** aria-pressed of B, I, U. */
export async function pressed(page: Page): Promise<{ bold: boolean; italic: boolean; underline: boolean }> {
  const v = async (f: 'bold' | 'italic' | 'underline') => (await formatButton(page, f).getAttribute('aria-pressed')) === 'true';
  return { bold: await v('bold'), italic: await v('italic'), underline: await v('underline') };
}

/** The editor's HTML with b/strong, i/em, u normalised to b, i, u. */
export async function editorHtml(page: Page, fieldId = 'question-text'): Promise<string> {
  const html = await page.locator(`#${fieldId}`).evaluate((e) => e.innerHTML);
  return html.replace(/<(\/?)strong>/g, '<$1b>').replace(/<(\/?)em>/g, '<$1i>');
}

export const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? document.activeElement?.tagName ?? '');

// ── Preview / print capture ──────────────────────────────────────────────────────────────────────────────────────────
// pdf-interop.js renders the PDF HTML in an off-screen div (left:-9999px) appended to <body>, rasterises it with html2canvas and
// removes it. The PDF itself is an image, so the HTML is captured as it is appended: that is exactly what the PDF shows.
const PDF_CAPTURE = `
  (() => {
    window.__pdfHtml = [];
    const start = () => new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) {
        if (n instanceof HTMLElement && n.parentElement === document.body && n.style && n.style.left === '-9999px' && n.innerHTML.length > 200) {
          window.__pdfHtml.push(n.innerHTML);
        }
      }
    }).observe(document.body, { childList: true });
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  })();
`;

export async function openPreview(page: Page, paperId: string): Promise<Locator> {
  await page.goto(`/exams/papers/${paperId}?view=preview`);
  const sheet = page.locator('[data-sheet-question]').first();
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  return page.locator('main');
}

/** Presses "Print selected" (question paper), saves the PDF download, and returns the HTML the PDF was drawn from. */
export async function printQuestionPaper(page: Page, evidenceName: string): Promise<string> {
  await page.evaluate(() => { (window as any).__pdfHtml = []; });
  const print = page.locator('[data-action="print-selected"]');
  await expect(print).toBeEnabled({ timeout: 60_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), print.click()]);
  mkdirSync(EV, { recursive: true });
  await download.saveAs(path.join(EV, `${evidenceName}.pdf`));
  const html = await page.evaluate(() => ((window as any).__pdfHtml as string[]).join('\n<!-- page -->\n'));
  saveEvidence(`${evidenceName}.pdf.html`, html);
  return html;
}

/** The PDF HTML's visible text, lower-cased (the PDF title-cases names: "Qa586 …"), styles dropped. */
export const htmlText = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').toLowerCase();

/** Renders captured PDF HTML on its own page and screenshots it (what the rasterised PDF shows). */
export async function screenshotHtml(browser: Browser, html: string, name: string) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 1100 } });
  const p = await ctx.newPage();
  await p.setContent(`<html><body style="margin:0;background:#fff"><div style="width:680px">${html}</div></body></html>`);
  await p.screenshot({ path: path.join(EV, `${name}.png`), fullPage: true });
  await ctx.close();
}
