/**
 * PR 586 / ClickUp z94x8e8qw3 — bold, italic and underline in the question editor.
 *
 * AC2.1 toolbar buttons [data-format=bold|italic|underline]; AC2.2 Ctrl+B / Ctrl+I / Ctrl+U; AC2.3 each toggles on and off;
 * AC2.4 combined on the same words; AC2.5 the button's pressed state follows the caret and the selection; AC2.6 survives save + reopen;
 * AC2.7 shows in the builder, the preview and the printed PDF; AC2.8 focus stays in the field after a toolbar click (first keypress lands).
 *
 * The toolbar is offered on the question text only (RichTextField #question-text); the option, answer, matching and sub-question fields
 * stay plain text boxes (they get the keyboard button, not B/I/U) — asserted below so the scope is explicit.
 * Storage: the paragraph text carries <b>, <i>, <u>; the builder, sheet and PDF render them through InlineFormatting as strong / em / u.
 * Classes: 9th (grade 9) and Play Group (grade K).
 */
import { test, expect, type Page } from '@playwright/test';
import * as h from './paper-helpers';

test.describe.configure({ mode: 'serial' });

let t: h.Tenant;
let page: Page;
let ninthPaper: string;
let pgPaper: string;
const run = `${Date.now() % 100000}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  t = await h.setupTenant('pr586fmt');
  ninthPaper = await h.createPaperApi(t, { title: `QA586 Format 9th ${run}`, cls: t.ninth, totalMarks: 40 });
  await h.addPartApi(t, ninthPaper, 'Part A', 40);
  pgPaper = await h.createPaperApi(t, { title: `QA586 Format PG ${run}`, cls: t.playGroup, totalMarks: 10, language: 'ur' });
  await h.addPartApi(t, pgPaper, 'Part A', 10);
  page = await h.ownerPage(browser, t);
});

test.afterAll(async () => {
  h.saveEvidence('formatting-errors.json', h.errorsOf(page));
  await page?.context().close();
});

const card = (text: string) => page.locator('main p').filter({ hasText: text }).first();

async function newShortQuestion(marks: number) {
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'ShortAnswer', marks);
  await h.questionEditor(page).click();
}

async function storedText(paperId: string, includes: string): Promise<string> {
  const q = h.questionsOf(await h.getPaperApi(t, paperId)).find((x) => x.text.replace(/<\/?[biu]>/g, '').includes(includes));
  expect(q, `question containing "${includes}"`).toBeTruthy();
  return q!.text;
}

test('AC2.1 AC2.4 AC2.6 AC2.7 AC2.8 toolbar B/I/U, combined, focus after click, save + reopen, builder + preview + PDF (9th) @critical', async ({ browser }) => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(5);
  await page.keyboard.type('Alpha Beta Gamma Delta Omega Tail');

  // AC2.1 + AC2.8: each button formats the selected word and the focus stays in the box.
  await h.selectWord(page, 'Beta');
  await h.formatButton(page, 'bold').click();
  expect(await h.activeId(page), 'focus after clicking B').toBe('question-text');
  await h.selectWord(page, 'Gamma');
  await h.formatButton(page, 'italic').click();
  expect(await h.activeId(page), 'focus after clicking I').toBe('question-text');
  await h.selectWord(page, 'Delta');
  await h.formatButton(page, 'underline').click();
  expect(await h.activeId(page), 'focus after clicking U').toBe('question-text');
  // AC2.4: all three on Omega.
  await h.selectWord(page, 'Omega');
  for (const f of ['bold', 'italic', 'underline'] as const) await h.formatButton(page, f).click();
  expect(await h.pressed(page), 'B, I and U pressed on Omega').toEqual({ bold: true, italic: true, underline: true });

  // AC2.8: caret at the end (after the plain word Tail), click B, and the very next keypresses land in the box, in bold.
  await h.caretAt(page, null);
  expect(await h.pressed(page), 'caret after plain Tail').toEqual({ bold: false, italic: false, underline: false });
  await h.formatButton(page, 'bold').click();
  expect(await h.activeId(page)).toBe('question-text');
  await page.keyboard.type('Zed');
  const html = await h.editorHtml(page);
  h.saveEvidence('ac2-toolbar-editor.html', html);
  await h.shot(page, 'ac2-1-toolbar-formatting-in-editor');
  expect(html).toContain('<b>Beta</b>');
  expect(html).toContain('<i>Gamma</i>');
  expect(html).toContain('<u>Delta</u>');
  expect(html).toMatch(/<(b|i|u)><(b|i|u)><(b|i|u)>Omega<\/\3><\/\2><\/\1>/);
  expect(html).toMatch(/<b>Zed<\/b>/);

  await h.saveQuestion(page);
  const stored = await storedText(ninthPaper, 'Alpha');
  h.saveEvidence('ac2-6-stored-text.txt', stored);
  expect(stored).toContain('<b>Beta</b>');
  expect(stored).toContain('<i>Gamma</i>');
  expect(stored).toContain('<u>Delta</u>');
  expect(stored).toMatch(/<([biu])><([biu])><([biu])>Omega<\/\3><\/\2><\/\1>/);
  expect(stored).toContain('<b>Zed</b>');

  // AC2.7 builder card.
  const p = card('Alpha');
  await expect(p.locator('strong', { hasText: 'Beta' })).toBeVisible();
  await expect(p.locator('em', { hasText: 'Gamma' })).toBeVisible();
  await expect(p.locator('u', { hasText: 'Delta' })).toBeVisible();
  await expect(p).not.toContainText('<b>');
  await h.shot(page, 'ac2-7-builder-card-formatting');

  // AC2.6 reopen: the box shows the formatting and the buttons follow the caret.
  await h.openExistingQuestion(page, t, ninthPaper, 'Alpha');
  await expect(h.questionEditor(page)).toContainText('Alpha Beta Gamma Delta Omega Tail');
  const reopened = await h.editorHtml(page);
  h.saveEvidence('ac2-6-reopened-editor.html', reopened);
  expect(reopened).toContain('<b>Beta</b>');
  expect(reopened).toContain('<i>Gamma</i>');
  expect(reopened).toContain('<u>Delta</u>');
  await h.caretAt(page, 'Beta', 2);
  expect(await h.pressed(page), 'caret in Beta after reopen').toEqual({ bold: true, italic: false, underline: false });
  await h.shot(page, 'ac2-6-reopened-editor');
  await page.locator('#question-cancel').click();
  await expect(h.questionEditor(page)).toBeHidden({ timeout: 15_000 });

  // AC2.7 preview + PDF.
  await h.openPreview(page, ninthPaper);
  const sheet = page.locator('[data-sheet-text]').filter({ hasText: 'Alpha' }).first();
  await expect(sheet.locator('strong', { hasText: 'Beta' })).toBeVisible();
  await expect(sheet.locator('em', { hasText: 'Gamma' })).toBeVisible();
  await expect(sheet.locator('u', { hasText: 'Delta' })).toBeVisible();
  await expect(sheet).not.toContainText('<b>');
  await h.shot(page, 'ac2-7-preview-formatting', true);
  const pdf = await h.printQuestionPaper(page, 'ac2-7-print-9th');
  await h.screenshotHtml(browser, pdf, 'ac2-7-print-9th-render');
  expect(pdf).toContain('<strong>Beta</strong>');
  expect(pdf).toContain('<em>Gamma</em>');
  expect(pdf).toContain('<u>Delta</u>');
  expect(pdf).toMatch(/<(strong|em|u)><(strong|em|u)><(strong|em|u)>Omega<\/\3><\/\2><\/\1>/);
  expect(pdf).not.toContain('&lt;b&gt;');
  await h.expectNoServerErrors(page, 'toolbar formatting');
});

test('AC2.2 AC2.3 Ctrl+B / Ctrl+I / Ctrl+U apply and remove, buttons remove too; only the kept styles are saved (9th)', async () => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(5);
  await page.keyboard.type('One Two Three Four');

  // Shortcuts on, then off again.
  await h.selectWord(page, 'Two');
  await page.keyboard.press('Control+b');
  expect(await h.editorHtml(page)).toContain('<b>Two</b>');
  await page.keyboard.press('Control+b');
  expect(await h.editorHtml(page)).not.toContain('<b>Two</b>');
  await page.keyboard.press('Control+i');
  expect(await h.editorHtml(page)).toContain('<i>Two</i>');
  await page.keyboard.press('Control+i');
  expect(await h.editorHtml(page)).not.toMatch(/<i>Two<\/i>/);
  await page.keyboard.press('Control+u');
  expect(await h.editorHtml(page)).toContain('<u>Two</u>');
  await page.keyboard.press('Control+u');
  expect(await h.editorHtml(page)).not.toMatch(/<u>Two<\/u>/);

  // Shortcuts kept on Three (bold + underline).
  await h.selectWord(page, 'Three');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+u');
  // Buttons: on and off again on Four.
  await h.selectWord(page, 'Four');
  await h.formatButton(page, 'italic').click();
  expect(await h.editorHtml(page)).toContain('<i>Four</i>');
  expect((await h.pressed(page)).italic).toBe(true);
  await h.formatButton(page, 'italic').click();
  expect(await h.editorHtml(page)).not.toContain('<i>Four</i>');
  expect((await h.pressed(page)).italic).toBe(false);
  await h.shot(page, 'ac2-2-shortcuts-toggle');

  await h.saveQuestion(page);
  const stored = await storedText(ninthPaper, 'One');
  h.saveEvidence('ac2-2-stored-text.txt', stored);
  expect(stored).toMatch(/^One Two <([bu])><([bu])>Three<\/\2><\/\1> Four$/);
  await expect(card('One Two').locator('strong u, u strong')).toHaveText('Three');
});

test('AC2.5 the pressed state follows the caret and the selection, including after a toolbar click and a shortcut with nothing selected', async () => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(5);
  await page.keyboard.type('Plain Strong Slanted Lined Mixed');
  await h.selectWord(page, 'Strong'); await h.formatButton(page, 'bold').click();
  await h.selectWord(page, 'Slanted'); await h.formatButton(page, 'italic').click();
  await h.selectWord(page, 'Lined'); await h.formatButton(page, 'underline').click();
  await h.selectWord(page, 'Mixed'); await h.formatButton(page, 'bold').click(); await h.formatButton(page, 'italic').click();

  const at: Record<string, unknown> = {};
  for (const [word, expected] of [
    ['Strong', { bold: true, italic: false, underline: false }],
    ['Plain', { bold: false, italic: false, underline: false }],
    ['Slanted', { bold: false, italic: true, underline: false }],
    ['Lined', { bold: false, italic: false, underline: true }],
    ['Mixed', { bold: true, italic: true, underline: false }],
  ] as const) {
    await h.caretAt(page, word, 2);
    at[`caret:${word}`] = await h.pressed(page);
    expect.soft(at[`caret:${word}`], `caret in ${word}`).toEqual(expected);
    await h.selectWord(page, word);
    at[`select:${word}`] = await h.pressed(page);
    expect.soft(at[`select:${word}`], `selection of ${word}`).toEqual(expected);
  }
  // Collapsed caret at the end of the plain word + B click: the button shows bold pending (typing after a styled word would continue it).
  await h.caretAt(page, 'Plain', 5);
  await h.formatButton(page, 'bold').click();
  at['button-on-collapsed'] = await h.pressed(page);
  expect.soft((at['button-on-collapsed'] as any).bold, 'B pressed after clicking it with a collapsed caret').toBe(true);
  await page.keyboard.type('x');
  await h.formatButton(page, 'bold').click();
  at['button-off-collapsed'] = await h.pressed(page);
  expect.soft((at['button-off-collapsed'] as any).bold, 'B released after clicking it again').toBe(false);
  h.saveEvidence('ac2-5-pressed-states.json', at);
  await h.shot(page, 'ac2-5-active-state');
  await page.locator('#question-cancel').click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible().catch(() => false)) await discard.click();
});

test('AC2.1 AC2.6 AC2.7 Play Group RTL paper: bold + underline on Urdu words; save, reopen, preview and PDF', async ({ browser }) => {
  await h.openBuilder(page, pgPaper);
  await newShortQuestion(5);
  await page.locator('[data-direction="rtl"]').click();
  await h.questionEditor(page).click();
  await page.keyboard.insertText('سوال اہم لفظ آخر');
  await h.selectWord(page, 'اہم');
  await h.formatButton(page, 'bold').click();
  await h.selectWord(page, 'لفظ');
  await page.keyboard.press('Control+u');
  expect(await h.activeId(page)).toBe('question-text');
  const html = await h.editorHtml(page);
  expect(html).toContain('<b>اہم</b>');
  expect(html).toContain('<u>لفظ</u>');
  await expect(h.questionEditor(page)).toHaveAttribute('dir', 'rtl');
  await h.shot(page, 'ac2-1-playgroup-urdu-bold-editor');
  await h.saveQuestion(page);

  const stored = await storedText(pgPaper, 'سوال');
  h.saveEvidence('ac2-playgroup-stored.txt', stored);
  expect(stored).toBe('سوال <b>اہم</b> <u>لفظ</u> آخر');
  await expect(card('سوال').locator('strong')).toHaveText('اہم');

  await h.openPreview(page, pgPaper);
  const sheet = page.locator('[data-sheet-text]').filter({ hasText: 'سوال' }).first();
  await expect(sheet.locator('strong')).toHaveText('اہم');
  await expect(sheet.locator('u')).toHaveText('لفظ');
  await h.shot(page, 'ac2-7-playgroup-preview', true);
  const pdf = await h.printQuestionPaper(page, 'ac2-7-print-playgroup');
  await h.screenshotHtml(browser, pdf, 'ac2-7-print-playgroup-render');
  expect(pdf).toContain('<strong>اہم</strong>');
  expect(pdf).toContain('<u>لفظ</u>');
  await h.expectNoServerErrors(page, 'play group formatting');
});

test('Formatting edge cases: style-only text is refused, pasted markup arrives plain, a new question opens clean, B/I/U is on the question text only', async () => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(2);
  // Style only: B pressed, nothing typed.
  await h.formatButton(page, 'bold').click();
  await page.locator('[data-action="save-question"]').click();
  await expect(page.getByText('Write the question before saving.').first()).toBeVisible({ timeout: 10_000 });
  await h.shot(page, 'ac2-edge-style-only-refused');

  // Paste rich HTML: plain text only.
  await h.questionEditor(page).click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<b style="color:red">Pasted</b> <script>x</script><img src=x onerror=alert(1)>');
    dt.setData('text/plain', 'Pasted plain');
    document.getElementById('question-text')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const pasted = await h.editorHtml(page);
  h.saveEvidence('ac2-edge-paste.html', pasted);
  expect(pasted).not.toMatch(/<img|<script|color:red/);
  await expect(h.questionEditor(page)).toContainText('Pasted plain');
  await h.saveQuestion(page);

  // The next Add question: empty box, nothing pressed.
  await h.openNewQuestion(page);
  await expect(h.questionEditor(page)).toHaveText('');
  expect(await h.pressed(page)).toEqual({ bold: false, italic: false, underline: false });
  // Toolbar scope: only #question-text has B/I/U; the answer box has a keyboard button and no format buttons.
  await h.setTypeAndMarks(page, 'ShortAnswer', 1);
  await expect(page.locator('#exam-question-drawer [data-format]')).toHaveCount(3);
  await expect(page.locator('#exam-question-drawer [data-rich-text-field]')).toHaveCount(1);
  await page.locator('#question-type').selectOption('MultipleChoice');
  await expect(page.locator('#exam-question-drawer [data-format]')).toHaveCount(3);
  await h.shot(page, 'ac2-scope-mcq-no-format-on-options', true);
  await page.locator('#question-cancel').click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await h.expectNoServerErrors(page, 'formatting edge cases');
});

test('C2 (z94x8efn8h) retest: after Ctrl+B / Ctrl+I / Ctrl+U with nothing selected, the toolbar button shows pressed before typing, and off again after the second press (AC2.5)', async () => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(5);
  await page.keyboard.type('Start ');
  const seen: Record<string, unknown> = {};
  // "Immediately": the fix reports on the keydown's next tick; a second is a generous ceiling for the round trip to .NET.
  const IMMEDIATE = { timeout: 1000, intervals: [50, 100, 200] };
  for (const [key, f] of [['Control+b', 'bold'], ['Control+i', 'italic'], ['Control+u', 'underline']] as const) {
    await h.caretAt(page, null);
    expect((await h.pressed(page))[f], `${f}: off before the shortcut`).toBe(false);
    const commandState = async () => page.evaluate((c) => document.queryCommandState(c), f);
    const t0 = Date.now();
    await page.keyboard.press(key);
    await expect.poll(async () => (await h.pressed(page))[f], { message: `${f}: button pressed before typing`, ...IMMEDIATE }).toBe(true);
    seen[`${f}:afterShortcut`] = { buttonPressed: (await h.pressed(page))[f], browserCommandState: await commandState(), ms: Date.now() - t0 };
    if (f === 'bold') await h.shot(page, 'c2-retest-after-ctrl-b-before-typing');
    expect(await commandState(), `${f}: browser has it pending`).toBe(true);
    await page.keyboard.type('k');
    await page.waitForTimeout(300);
    seen[`${f}:afterTyping`] = { buttonPressed: (await h.pressed(page))[f], browserCommandState: await commandState() };
    expect((await h.pressed(page))[f], `${f}: still pressed after typing`).toBe(true);
    // Second press, nothing selected: off at once, before typing.
    await page.keyboard.press(key);
    await expect.poll(async () => (await h.pressed(page))[f], { message: `${f}: button released by the second shortcut`, ...IMMEDIATE }).toBe(false);
    seen[`${f}:afterSecondShortcut`] = { buttonPressed: (await h.pressed(page))[f], browserCommandState: await commandState() };
    await page.keyboard.type(' ');
  }
  // The other buttons are untouched by each shortcut.
  const typedHtml = await h.editorHtml(page);
  seen.typedHtml = typedHtml;
  for (const tag of ['b', 'i', 'u']) expect(typedHtml, `the letter after Ctrl+${tag.toUpperCase()} is styled`).toContain(`<${tag}>k</${tag}>`);

  // Same shortcut on a selected word, for scope (no regression).
  await h.selectWord(page, 'Start');
  await page.keyboard.press('Control+b');
  await expect.poll(async () => (await h.pressed(page)).bold, { message: 'bold pressed on a selected word', ...IMMEDIATE }).toBe(true);
  seen['bold:selectedWord'] = { buttonPressed: (await h.pressed(page)).bold, browserCommandState: await page.evaluate(() => document.queryCommandState('bold')) };
  expect(await h.editorHtml(page)).toContain('<b>Start</b>');
  // ...and Ctrl+B again on the same selection removes it.
  await page.keyboard.press('Control+b');
  await expect.poll(async () => (await h.pressed(page)).bold, { message: 'bold released on the selected word', ...IMMEDIATE }).toBe(false);
  expect(await h.editorHtml(page)).not.toContain('<b>Start</b>');
  seen.editorHtml = await h.editorHtml(page);
  h.saveEvidence('c2-retest-shortcut-pressed-state.json', seen);
  await h.shot(page, 'c2-retest-shortcut-pressed-state');
  await page.locator('#question-cancel').click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible({ timeout: 3000 }).catch(() => false)) await discard.click();
});

test('C2 (z94x8efn8h) side checks: the shortcut fix on an empty box, Ctrl+Shift+B (not a format shortcut) and a toolbar click with nothing selected', async () => {
  await h.openBuilder(page, ninthPaper);
  await newShortQuestion(1);
  const seen: Record<string, unknown> = {};
  const IMMEDIATE = { timeout: 1000, intervals: [50, 100, 200] };
  // Empty box: Ctrl+I first thing.
  await page.keyboard.press('Control+i');
  await expect.poll(async () => (await h.pressed(page)).italic, { message: 'italic pressed on an empty box', ...IMMEDIATE }).toBe(true);
  await page.keyboard.type('Lean');
  expect(await h.editorHtml(page)).toContain('<i>Lean</i>');
  await page.keyboard.press('Control+i');
  await expect.poll(async () => (await h.pressed(page)).italic, IMMEDIATE).toBe(false);
  await page.keyboard.type(' plain');
  seen.emptyBox = await h.editorHtml(page);
  // Ctrl+Shift+B is not a format shortcut: no button changes.
  await page.keyboard.press('Control+Shift+B');
  await page.waitForTimeout(400);
  seen.ctrlShiftB = { pressed: await h.pressed(page), html: await h.editorHtml(page) };
  expect(await h.pressed(page)).toEqual({ bold: false, italic: false, underline: false });
  // Toolbar U with nothing selected (pre-existing path): pressed, then the letter is underlined.
  await h.caretAt(page, null);
  await h.formatButton(page, 'underline').click();
  await expect.poll(async () => (await h.pressed(page)).underline, IMMEDIATE).toBe(true);
  await page.keyboard.type('Z');
  expect(await h.editorHtml(page)).toContain('<u>Z</u>');
  seen.toolbarU = await h.editorHtml(page);
  h.saveEvidence('c2-retest-side-checks.json', seen);
  await h.saveQuestion(page);
  const stored = await storedText(ninthPaper, 'Lean');
  expect(stored).toContain('<i>Lean</i>');
  expect(stored).toContain('<u>Z</u>');
  await h.expectNoServerErrors(page, 'C2 side checks');
});
