/**
 * PR 586 / ClickUp z94x8e91pb — the on-screen Urdu keyboard when the question is written right to left.
 *
 * AC3.1 Right to left + the field's keyboard button shows Urdu keys (ے, ۱), not the English layout.
 * AC3.2 (Jamie) the text is laid out RTL and the caret sits on the correct (left, logical end) side.
 * AC3.3 (Jamie) mixed Urdu + English / numbers stays usable.
 * AC3.4 (Jamie) on-screen and physical Backspace, and a caret placed mid-word: one whole letter at a time, inserted where the caret is.
 * AC3.5 (Jamie) saved text reopens, previews and prints correctly (RTL).
 * AC3.6 (Jamie) the keyboard closes cleanly (Close and its toggle).
 * AC3.7 (Jamie) back to Left to right: English layout, English typing LTR.
 * Every field with a keyboard button: question text, model answer, options A–D, matching columns A/B, grouped sub-question text + answer.
 * Classes: 9th (grade 9) and Play Group (grade K).
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import * as h from './paper-helpers';

test.describe.configure({ mode: 'serial' });

let t: h.Tenant;
let page: Page;
let ninthPaper: string;
let pgPaper: string;
const run = `${Date.now() % 100000}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  t = await h.setupTenant('pr586urdu');
  ninthPaper = await h.createPaperApi(t, { title: `QA586 Urdu 9th ${run}`, cls: t.ninth, totalMarks: 50, language: 'ur' });
  await h.addPartApi(t, ninthPaper, 'Part A', 50);
  pgPaper = await h.createPaperApi(t, { title: `QA586 Urdu PG ${run}`, cls: t.playGroup, totalMarks: 10, language: 'ur' });
  await h.addPartApi(t, pgPaper, 'Part A', 10);
  page = await h.ownerPage(browser, t);
});

test.afterAll(async () => {
  h.saveEvidence('urdu-keyboard-errors.json', h.errorsOf(page));
  await page?.context().close();
});

const keyboard = (): Locator => page.locator('#exam-question-drawer [data-text-keyboard]');
const toggle = (fieldId: string): Locator => page.locator(`#exam-question-drawer [data-keyboard-for="${fieldId}"]`);
const key = (k: string): Locator => keyboard().locator(`[data-keyboard-key="${k}"]`);
const card = (text: string) => page.locator('main p').filter({ hasText: text }).first();

async function typeKeys(keys: string[]) {
  for (const k of keys) {
    if (k === ' ') await keyboard().locator('[data-keyboard-action="space"]').click();
    else await key(k).click();
  }
}

async function fieldText(fieldId: string): Promise<string> {
  return page.locator(`#${fieldId}`).evaluate((e) => (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.value : (e as HTMLElement).innerText));
}

/** Direction, focus and caret facts for a field (contenteditable or text box). */
async function caretFacts(fieldId: string) {
  return page.evaluate((id) => {
    const el = document.getElementById(id)!;
    const dir = getComputedStyle(el).direction;
    const focused = document.activeElement === el;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      return { dir, attrDir: el.getAttribute('dir'), focused, caret: el.selectionStart, length: el.value.length };
    }
    const s = getSelection()!;
    const r = s.rangeCount ? s.getRangeAt(0) : null;
    let caret = -1;
    if (r && el.contains(r.startContainer)) {
      const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(r.startContainer, r.startOffset);
      caret = pre.toString().length;
    }
    const atEnd = !!r && r.collapsed && caret === (el.textContent ?? '').length;
    const rect = r ? (r.getClientRects()[0] ?? r.getBoundingClientRect()) : null;
    const all = document.createRange(); all.selectNodeContents(el);
    const text = all.getBoundingClientRect();
    return { dir, attrDir: el.getAttribute('dir'), focused, atEnd, caret, caretX: rect?.left ?? null, textLeft: text.left, textRight: text.right };
  }, fieldId);
}

async function setCaret(fieldId: string, index: number) {
  await page.evaluate(({ id, i }) => {
    const el = document.getElementById(id)!;
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) { el.setSelectionRange(i, i); return; }
    const n = el.firstChild!;
    const r = document.createRange(); r.setStart(n, i); r.collapse(true);
    const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
  }, { id: fieldId, i: index });
  await page.waitForTimeout(150);
}

async function cancelEditor() {
  await page.locator('#question-cancel').click();
  const discard = page.getByRole('button', { name: 'Discard' });
  if (await discard.isVisible({ timeout: 3000 }).catch(() => false)) await discard.click();
  await expect(h.questionEditor(page)).toBeHidden({ timeout: 15_000 });
}

test('AC3.1 AC3.2 AC3.6 AC3.7 question text (9th): RTL shows Urdu keys, RTL text with the caret at the logical end, clean close, back to LTR English', async () => {
  await h.openBuilder(page, ninthPaper);
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'ShortAnswer', 5);

  // AC3.1
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();
  await expect(keyboard()).toBeVisible();
  await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'ur');
  await expect(key('ے')).toBeVisible();
  await expect(key('۱')).toBeVisible();
  await expect(key('q')).toHaveCount(0);
  await expect(keyboard().locator('[data-keyboard-language="ur"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle('question-text')).toHaveAttribute('aria-pressed', 'true');
  await h.shot(page, 'ac3-1-urdu-keyboard-question-text');

  // AC3.2: keys type RTL text; focus stays in the box; the caret is at the logical end, on the left of the RTL run.
  await typeKeys(['ا', 'ر', 'د', 'و', ' ', 'س', 'و', 'ا', 'ل']);
  expect(await fieldText('question-text')).toBe('اردو سوال');
  const facts = await caretFacts('question-text');
  h.saveEvidence('ac3-2-caret-facts.json', facts);
  expect(facts).toMatchObject({ dir: 'rtl', attrDir: 'rtl', focused: true, atEnd: true });
  expect(Math.abs((facts as any).caretX - (facts as any).textLeft), 'caret on the left edge of the RTL text').toBeLessThanOrEqual(3);
  await h.shot(page, 'ac3-2-rtl-text-caret');

  // AC3.6: Close button, then the toggle twice.
  await keyboard().locator('[data-action="close-keyboard"]').click();
  await expect(keyboard()).toHaveCount(0);
  await expect(toggle('question-text')).toHaveAttribute('aria-pressed', 'false');
  await toggle('question-text').click();
  await expect(keyboard()).toBeVisible();
  await toggle('question-text').click();
  await expect(keyboard()).toHaveCount(0);
  expect(await fieldText('question-text'), 'closing does not touch the text').toBe('اردو سوال');
  await h.shot(page, 'ac3-6-keyboard-closed');

  // AC3.7: Left to right -> English layout, English typing LTR.
  await page.locator('[data-direction="ltr"]').click();
  await expect(h.questionEditor(page)).toHaveAttribute('dir', 'ltr');
  await toggle('question-text').click();
  await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'en');
  await expect(key('q')).toBeVisible();
  await expect(key('ے')).toHaveCount(0);
  await keyboard().locator('[data-action="close-keyboard"]').click();
  await h.caretAt(page, null);
  await page.keyboard.type(' Hello 42');
  const ltr = await caretFacts('question-text');
  expect(ltr).toMatchObject({ dir: 'ltr', attrDir: 'ltr', atEnd: true });
  expect(await fieldText('question-text')).toBe('اردو سوال Hello 42');
  await h.shot(page, 'ac3-7-back-to-ltr-english');

  // The keyboard's own اردو / English switch drives the direction too.
  await toggle('question-text').click();
  await keyboard().locator('[data-keyboard-language="ur"]').click();
  await expect(page.locator('[data-direction="rtl"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(h.questionEditor(page)).toHaveAttribute('dir', 'rtl');
  await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'ur');
  await keyboard().locator('[data-keyboard-language="en"]').click();
  await expect(page.locator('[data-direction="ltr"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'en');
  await cancelEditor();
  await h.expectNoServerErrors(page, 'urdu keyboard question text');
});

test('AC3.3 AC3.4 AC3.5 question text (Play Group): mixed Urdu + English + digits, mid-word insert and Backspace, save, reopen, preview and PDF @critical', async ({ browser }) => {
  await h.openBuilder(page, pgPaper);
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'ShortAnswer', 5);
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();

  // AC3.3: Urdu keys, physical English + digits, Urdu digits.
  await typeKeys(['س', 'و', 'ا', 'ل', ' ']);
  await page.keyboard.type('ABC 123 ');
  await typeKeys(['۱', '۲', ' ', 'ک', 'ی', 'ا']);
  expect(await fieldText('question-text')).toBe('سوال ABC 123 ۱۲ کیا');

  // AC3.4: caret mid-word (after "سو"), on-screen key inserts there; on-screen Backspace removes exactly that letter.
  await setCaret('question-text', 2);
  await key('ب').click();
  expect(await fieldText('question-text')).toBe('سوبال ABC 123 ۱۲ کیا');
  await keyboard().locator('[data-keyboard-action="backspace"]').click();
  expect(await fieldText('question-text')).toBe('سوال ABC 123 ۱۲ کیا');
  // Physical Backspace at the end removes one whole letter.
  await h.caretAt(page, null);
  await page.keyboard.press('Backspace');
  expect(await fieldText('question-text')).toBe('سوال ABC 123 ۱۲ کی');
  await key('ے').click();
  const text = 'سوال ABC 123 ۱۲ کیے';
  expect(await fieldText('question-text')).toBe(text);
  await h.shot(page, 'ac3-3-mixed-urdu-english-digits');
  await keyboard().locator('[data-action="close-keyboard"]').click();
  await h.saveQuestion(page);

  // AC3.5: stored exactly, RTL; builder card RTL; reopen RTL with the same text.
  const saved = await h.getPaperApi(t, pgPaper);
  const q = saved.parts[0].questions.find((x: any) => String(x.contentJson).includes('ABC'));
  h.saveEvidence('ac3-5-stored-question.json', q);
  const para = JSON.parse(q.contentJson).find((b: any) => b.type === 'paragraph');
  expect(para).toMatchObject({ text, direction: 'rtl' });
  await expect(card('ABC 123')).toHaveAttribute('dir', 'rtl');
  await expect(card('ABC 123')).toHaveText(text);
  await h.openExistingQuestion(page, t, pgPaper, 'ABC 123');
  await expect(h.questionEditor(page)).toHaveText(text);
  await expect(h.questionEditor(page)).toHaveAttribute('dir', 'rtl');
  await toggle('question-text').click();
  await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'ur');
  await h.shot(page, 'ac3-5-reopened-rtl');
  await cancelEditor();

  await h.openPreview(page, pgPaper);
  const sheet = page.locator('[data-sheet-text]').filter({ hasText: 'ABC 123' }).first();
  await expect(sheet).toHaveText(text);
  await expect(sheet).toHaveAttribute('dir', 'rtl');
  await h.shot(page, 'ac3-5-preview-rtl', true);
  const pdf = await h.printQuestionPaper(page, 'ac3-5-print-playgroup');
  await h.screenshotHtml(browser, pdf, 'ac3-5-print-playgroup-render');
  expect(pdf).toContain(text);
  expect(pdf).toMatch(/dir="rtl"[^>]*>[^<]*سوال ABC 123/);
  await h.expectNoServerErrors(page, 'urdu keyboard mixed text');
});

test('AC3.1 AC3.3 AC3.4 AC3.5 every keyboard field (9th): model answer and options A–D type Urdu, keep the caret mid-word, save and print', async ({ browser }) => {
  await h.openBuilder(page, ninthPaper);
  await h.openNewQuestion(page);
  // Type and marks only: the model answer stays empty for the keyboard (an emptied answer is C3, below).
  await page.locator('#question-type').selectOption('ShortAnswer');
  await page.locator('#question-marks').fill('5');
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();
  await typeKeys(['ج', 'و', 'ا', 'ب']);

  // Model answer (textarea): the one keyboard moves under it and types into it.
  await toggle('question-answer').click();
  await expect(keyboard()).toHaveCount(1);
  await expect(toggle('question-answer')).toHaveAttribute('aria-pressed', 'true');
  await typeKeys(['ص', 'ح', 'ی', 'ح']);
  expect(await fieldText('question-text'), 'the question text is left alone').toBe('جواب');
  await page.keyboard.type(' OK 7');
  await setCaret('question-answer', 2);
  await key('ت').click();
  expect(await fieldText('question-answer')).toBe('صحتیح OK 7');
  await keyboard().locator('[data-keyboard-action="backspace"]').click();
  expect(await fieldText('question-answer')).toBe('صحیح OK 7');
  expect(await caretFacts('question-answer')).toMatchObject({ dir: 'rtl', focused: true, caret: 2 });
  await h.shot(page, 'ac3-1-answer-field-keyboard');
  await h.saveQuestion(page);
  const short = (await h.getPaperApi(t, ninthPaper)).parts[0].questions.find((x: any) => String(x.contentJson).includes('جواب'));
  h.saveEvidence('ac3-answer-stored.json', short);
  expect(JSON.parse(short.answerDefinitionJson).text).toBe('صحیح OK 7');

  // Multiple choice: options A–D.
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'MultipleChoice', 4);
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();
  await typeKeys(['ک', 'و', 'ن']);
  const options: Record<string, string[]> = { a: ['ا', 'ل', 'ف'], b: ['ب', 'ے'], c: ['ج', 'ی', 'م'], d: ['د', 'ا', 'ل'] };
  for (const [letter, keys] of Object.entries(options)) {
    const id = `question-option-${letter}`;
    await toggle(id).click();
    await expect(keyboard()).toHaveCount(1);
    await expect(keyboard()).toHaveAttribute('data-text-keyboard', 'ur');
    await typeKeys(keys);
    await page.keyboard.type(' 1');
    expect(await fieldText(id), `option ${letter}`).toBe(`${keys.join('')} 1`);
    expect((await caretFacts(id)).dir).toBe('rtl');
  }
  // Mid-word + Backspace in option B (a single-line box).
  await toggle('question-option-b').click();
  await setCaret('question-option-b', 1);
  await key('ھ').click();
  expect(await fieldText('question-option-b')).toBe('بھے 1');
  await keyboard().locator('[data-keyboard-action="backspace"]').click();
  expect(await fieldText('question-option-b')).toBe('بے 1');
  // Enter does nothing in a single-line box.
  await keyboard().locator('[data-keyboard-action="enter"]').click();
  expect(await fieldText('question-option-b')).toBe('بے 1');
  await h.shot(page, 'ac3-1-options-keyboard', true);
  await h.saveQuestion(page);
  const mcq = (await h.getPaperApi(t, ninthPaper)).parts[0].questions.find((x: any) => String(x.contentJson).includes('کون'));
  h.saveEvidence('ac3-options-stored.json', mcq);
  expect(JSON.parse(mcq.answerDefinitionJson).options.map((o: any) => o.text)).toEqual(['الف 1', 'بے 1', 'جیم 1', 'دال 1']);

  await h.openPreview(page, ninthPaper);
  await h.shot(page, 'ac3-5-options-preview', true);
  const pdf = await h.printQuestionPaper(page, 'ac3-5-print-9th-options');
  await h.screenshotHtml(browser, pdf, 'ac3-5-print-9th-options-render');
  for (const v of ['جواب', 'کون', 'الف 1', 'بے 1', 'جیم 1', 'دال 1']) expect(pdf).toContain(v);
  await h.expectNoServerErrors(page, 'urdu keyboard answer + options');
});

test('AC3.1 AC3.4 every keyboard field (9th): matching columns A/B and grouped sub-question text + answer', async () => {
  await h.openBuilder(page, ninthPaper);
  // Column matching: two rows, four fields.
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'ColumnMatching', 4);
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();
  await typeKeys(['ج', 'و', 'ڑ', 'ی', 'ں']);
  const matching: Record<string, string[]> = {
    'question-match-left-1': ['س', 'ب', 'ز'], 'question-match-right-1': ['ر', 'ن', 'گ'],
    'question-match-left-2': ['ا', 'م'], 'question-match-right-2': ['پ', 'ھ', 'ل'],
  };
  for (const [id, keys] of Object.entries(matching)) {
    await toggle(id).click();
    await expect(keyboard()).toHaveCount(1);
    await typeKeys(keys);
    expect(await fieldText(id), id).toBe(keys.join(''));
    expect((await caretFacts(id)).dir).toBe('rtl');
  }
  // Row 3 (the editor starts with three rows): keyboard open on it, then Remove row 3 closes the keyboard with the row.
  await toggle('question-match-left-3').click();
  await typeKeys(['ک', 'ل']);
  expect(await fieldText('question-match-left-3')).toBe('کل');
  await h.shot(page, 'ac3-1-matching-keyboard', true);
  await page.getByRole('button', { name: 'Remove row 3' }).click();
  await expect(keyboard()).toHaveCount(0);
  await expect(page.locator('#question-match-left-3')).toHaveCount(0);
  await h.saveQuestion(page);
  const match = (await h.getPaperApi(t, ninthPaper)).parts[0].questions.find((x: any) => String(x.contentJson).includes('جوڑیں'));
  h.saveEvidence('ac3-matching-stored.json', match);
  for (const keys of Object.values(matching)) expect(match.contentJson + match.answerDefinitionJson).toContain(keys.join(''));

  // Grouped questions: two items, text + answer each.
  await h.openNewQuestion(page);
  await h.setTypeAndMarks(page, 'GroupedQuestions', 4);
  await page.locator('[data-direction="rtl"]').click();
  await toggle('question-text').click();
  await typeKeys(['گ', 'ر', 'و', 'پ']);
  const grouped: Record<string, string[]> = {
    'question-item-1-text': ['ا', 'ی', 'ک'], 'question-item-1-answer': ['ہ', 'ا', 'ں'],
    'question-item-2-text': ['د', 'و'], 'question-item-2-answer': ['ن', 'ہ', 'ی', 'ں'],
  };
  for (const [id, keys] of Object.entries(grouped)) {
    await toggle(id).click();
    await expect(keyboard()).toHaveCount(1);
    await typeKeys(keys);
    expect(await fieldText(id), id).toBe(keys.join(''));
  }
  // Mid-word + Backspace in a sub-question textarea.
  // The keyboard is still on this field from the loop (its toggle again would close it).
  await expect(toggle('question-item-2-answer')).toHaveAttribute('aria-pressed', 'true');
  await setCaret('question-item-2-answer', 2);
  await key('ڈ').click();
  expect(await fieldText('question-item-2-answer')).toBe('نہڈیں');
  await keyboard().locator('[data-keyboard-action="backspace"]').click();
  expect(await fieldText('question-item-2-answer')).toBe('نہیں');
  await h.shot(page, 'ac3-1-grouped-keyboard', true);
  await h.saveQuestion(page);
  const grp = (await h.getPaperApi(t, ninthPaper)).parts[0].questions.find((x: any) => String(x.contentJson).includes('گروپ'));
  h.saveEvidence('ac3-grouped-stored.json', grp);
  for (const keys of Object.values(grouped)) expect(grp.contentJson + grp.answerDefinitionJson).toContain(keys.join(''));
  await h.expectNoServerErrors(page, 'urdu keyboard matching + grouped');
});

/** Where the one keyboard is and which toggle is pressed. */
async function keyboardPlace() {
  return page.evaluate(() => {
    const k = document.querySelector('#exam-question-drawer [data-text-keyboard]');
    const a = document.getElementById('question-answer')!;
    return {
      keyboardShown: !!k,
      keyboardUnderAnswer: k ? !!(a.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) : false,
      answerToggle: document.querySelector('[data-keyboard-for="question-answer"]')?.getAttribute('aria-pressed'),
      textToggle: document.querySelector('[data-keyboard-for="question-text"]')?.getAttribute('aria-pressed'),
      answerInvalid: a.getAttribute('aria-invalid'),
    };
  });
}

test('C3 (z94x8efn8j) retest: after emptying a model answer, the first click on its keyboard button opens the keyboard there and keys type into the answer, never the question text', async () => {
  await h.openBuilder(page, ninthPaper);
  const seen: Record<string, unknown> = {};
  const variants = [
    ['keyboard-closed', 'ShortAnswer'], ['keyboard-on-question-text', 'ShortAnswer'], ['long-answer-keyboard-on-question-text', 'LongAnswer'],
  ] as const;
  const buttonTop = () => toggle('question-answer').evaluate((b) => Math.round(b.getBoundingClientRect().top - document.getElementById('question-answer')!.getBoundingClientRect().top));
  for (const [variant, type] of variants) {
    await h.openNewQuestion(page);
    await page.locator('#question-type').selectOption(type);
    await page.locator('#question-marks').fill('5');
    await page.locator('[data-direction="rtl"]').click();
    if (variant !== 'keyboard-closed') {
      await toggle('question-text').click();
      await key('ج').click();
    }
    // A teacher writes a model answer, moves on, comes back, clears it, and clicks the answer's keyboard button (one click).
    await page.locator('#question-answer').click();
    await page.keyboard.type('model');
    await page.locator('#question-marks').click();
    await page.locator('#question-answer').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    // The button relative to the box before the blur raises the error (the fix holds it to the box's top).
    const offsetBefore = await buttonTop();
    await toggle('question-answer').click();
    await page.waitForTimeout(800);
    const afterFirstClick = await keyboardPlace();
    const offsetAfter = await buttonTop();
    const errorShown = await page.locator('#question-answer-error').isVisible().catch(() => false);
    await h.shot(page, `c3-retest-answer-keyboard-first-click-${variant}`);
    let keyLandedIn = 'no keyboard';
    if (await keyboard().count()) {
      await key('ب').click();
      await key('ن').click();
      keyLandedIn = (await fieldText('question-answer')).includes('ب') ? 'answer' : (await fieldText('question-text')).includes('ب') ? 'question text' : 'nowhere';
    }
    const answer = await fieldText('question-answer');
    const questionText = await fieldText('question-text');
    seen[variant] = { type, afterFirstClick, errorShownAfterBlur: errorShown, buttonOffsetFromBoxTop: { before: offsetBefore, after: offsetAfter }, keyLandedIn, answer, questionText };
    await h.shot(page, `c3-retest-answer-keyboard-typed-${variant}`);
    await cancelEditor();
  }
  h.saveEvidence('c3-retest-answer-keyboard-first-click.json', seen);
  for (const [variant] of variants) {
    const s = seen[variant] as any;
    expect({ variant, under: s.afterFirstClick.keyboardUnderAnswer, pressed: s.afterFirstClick.answerToggle, textToggle: s.afterFirstClick.textToggle, keyLandedIn: s.keyLandedIn, answer: s.answer })
      .toEqual({ variant, under: true, pressed: 'true', textToggle: 'false', keyLandedIn: 'answer', answer: 'بن' });
    expect(s.questionText.trim(), `${variant}: question text untouched`).toBe(variant === 'keyboard-closed' ? '' : 'ج');
    expect(s.buttonOffsetFromBoxTop.after, `${variant}: the button did not move when the error appeared`).toBe(s.buttonOffsetFromBoxTop.before);
  }
});

