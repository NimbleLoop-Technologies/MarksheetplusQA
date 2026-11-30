/**
 * PR 587 (ClickUp z94x8ef64a) prod sign-in layout hotfix.
 *
 * A browser holding a cached v1 css/app.css after v2 left the AuthApp sign-in form full width with no
 * centred card. The fix appends a content hash (?v=) to css/app.css and css/tailwindui.css in App.razor.
 * A fresh stack looks right on base and head alike, so these specs measure the live card at every
 * viewport AND assert the cache-bust, and prove the oracle by simulating the stale stylesheet.
 *
 * AC1–AC8, AC10, AC11. AC9 (end-to-end sign-in per persona) is in pr587-signin-e2e.spec.ts.
 * Local stack only; no seeded data is touched. One throwaway registration (register → verify) per run.
 */
import { test, expect, type Page } from '@playwright/test';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const AUTH = process.env.QA_AUTH_URL ?? 'https://localhost:64704';
const OTP = process.env.QA_OTP ?? '000000';
const EV = process.env.QA_EVIDENCE_DIR ?? path.join(__dirname, '..', '..', 'test-results', 'evidence-pr587');

type Vp = { name: string; width: number; height: number; desktop: boolean };
const VIEWPORTS: Vp[] = [
  { name: 'desktop-1440', width: 1440, height: 900, desktop: true },
  { name: 'desktop-1280', width: 1280, height: 800, desktop: true },
  { name: 'tablet-768', width: 768, height: 1024, desktop: true }, // sm: (640px+) card width applies
  { name: 'mobile-390', width: 390, height: 844, desktop: false },
  { name: 'mobile-375', width: 375, height: 667, desktop: false },
];
const DESKTOP = VIEWPORTS[0];
const MOBILE = VIEWPORTS[4];

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const letters = (n: number) => Array.from({ length: n }, () => LETTERS[randomInt(26)]).join('');
/** Nobody registers this: the forgot-password step answers the same way whether or not an account exists. */
const NOBODY = `qa587-nobody+${letters(6)}@testenv.local`;

test.describe.configure({ mode: 'serial' });

// ── Guards: AC11 (no page error / HTTP 5xx on the auth screens) ───────────────────────────────────
type Problems = { pageErrors: string[]; serverErrors: string[] };
const problems = new WeakMap<Page, Problems>();

test.beforeEach(async ({ page }) => {
  const p: Problems = { pageErrors: [], serverErrors: [] };
  problems.set(page, p);
  const authOrigin = new URL(AUTH).origin;
  // Scoped to the AuthApp: once verify hands off to the WebApp, the local stack's self-signed cert makes its
  // service-worker registration throw a SecurityError that has nothing to do with the auth screens.
  page.on('pageerror', (e) => { if (page.url().startsWith(authOrigin)) p.pageErrors.push(String(e)); });
  page.on('response', (r) => { if (r.status() >= 500) p.serverErrors.push(`${r.request().method()} ${r.url()} → ${r.status()}`); });
});

test.afterEach(async ({ page }) => {
  const p = problems.get(page)!;
  expect(p.pageErrors, 'AC11: no uncaught page errors').toEqual([]);
  expect(p.serverErrors, 'AC11: no HTTP 5xx').toEqual([]);
});

// ── Measurement ──────────────────────────────────────────────────────────────────────────────────
type Box = { left: number; right: number; width: number };
type Layout = {
  vw: number;
  scrollWidth: number;
  card: Box & { variant: string | null };
  body: Box | null;
  /** Every visible label / input / button / alert inside the card. */
  parts: (Box & { what: string })[];
};

async function measure(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
    const cards = Array.from(document.querySelectorAll('[data-auth-card]')).filter((c) => (c as HTMLElement).offsetParent !== null);
    if (cards.length !== 1) throw new Error(`expected one visible [data-auth-card], found ${cards.length}`);
    const card = cards[0];
    const parts = Array.from(card.querySelectorAll('label, input, button, [role="alert"], textarea, select'))
      .filter((el) => (el as HTMLElement).offsetParent !== null && el.getBoundingClientRect().width > 0)
      .map((el) => ({ ...box(el), what: `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} "${(el.textContent ?? '').trim().slice(0, 30)}"` }));
    const body = card.querySelector('[data-auth-body]');
    return {
      vw: document.documentElement.clientWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      card: { ...box(card), variant: card.getAttribute('data-auth-card') },
      body: body ? box(body) : null,
      parts,
    };
  });
}

/** AC1/AC3/AC5: centred 400–480 px card from 640 px, padded full width on phones, nothing past the card, no horizontal scroll. */
function expectLayout(m: Layout, vp: Vp, where: string) {
  const ctx = `${where} @ ${vp.name}`;
  expect(m.scrollWidth, `${ctx}: no horizontal scroll (scrollWidth ${m.scrollWidth} vs ${m.vw})`).toBeLessThanOrEqual(m.vw + 1);
  const leftGap = m.card.left;
  const rightGap = m.vw - m.card.right;
  expect(Math.abs(leftGap - rightGap), `${ctx}: card centred (left ${leftGap.toFixed(1)}, right ${rightGap.toFixed(1)})`).toBeLessThanOrEqual(2);
  if (vp.desktop) {
    expect(m.card.width, `${ctx}: card width ${m.card.width.toFixed(1)} is a 400–480 px column, not full width`).toBeGreaterThanOrEqual(398);
    expect(m.card.width, `${ctx}: card width ${m.card.width.toFixed(1)} is a 400–480 px column, not full width`).toBeLessThanOrEqual(482);
  } else {
    expect(leftGap, `${ctx}: normal side padding (${leftGap.toFixed(1)} px)`).toBeGreaterThanOrEqual(12);
    expect(leftGap, `${ctx}: normal side padding (${leftGap.toFixed(1)} px)`).toBeLessThanOrEqual(40);
    expect(m.card.width, `${ctx}: form fills the width`).toBeGreaterThanOrEqual(m.vw - 80);
  }
  for (const p of m.parts) {
    expect(p.left, `${ctx}: ${p.what} not clipped left of the card`).toBeGreaterThanOrEqual(m.card.left - 1);
    expect(p.right, `${ctx}: ${p.what} not past the card's right edge`).toBeLessThanOrEqual(m.card.right + 1);
  }
}

/** AC2: label, field and primary button share the card body's column. */
async function expectAligned(page: Page, label: string, button: string, ctx: string) {
  const body = (await page.locator('[data-auth-body]').boundingBox())!;
  const lab = (await page.locator('[data-auth-body] label').filter({ hasText: label }).first().boundingBox())!;
  const input = (await page.getByRole('textbox', { name: label, exact: true }).boundingBox())!;
  const btn = (await page.getByRole('button', { name: button, exact: true }).boundingBox())!;
  expect(Math.abs(lab.x - body.x), `${ctx}: label starts at the card body's left edge`).toBeLessThanOrEqual(2);
  expect(Math.abs(input.x - body.x), `${ctx}: field starts at the card body's left edge`).toBeLessThanOrEqual(2);
  expect(Math.abs(btn.x - body.x), `${ctx}: button starts at the card body's left edge`).toBeLessThanOrEqual(2);
  expect(Math.abs(input.width - body.width), `${ctx}: field spans the card body`).toBeLessThanOrEqual(2);
  expect(Math.abs(btn.width - body.width), `${ctx}: button spans the card body`).toBeLessThanOrEqual(2);
  expect(lab.y, `${ctx}: label above the field`).toBeLessThan(input.y);
  expect(input.y, `${ctx}: button below the field`).toBeLessThan(btn.y);
}

async function shot(page: Page, name: string) {
  mkdirSync(EV, { recursive: true });
  await page.screenshot({ path: path.join(EV, `pr587-${name}.png`), fullPage: true });
}

/** Measures and screenshots one auth screen at every viewport (the page is resized in place: no extra auth calls). */
async function sweep(page: Page, slug: string, heading: string) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await page.waitForTimeout(150);
    expectLayout(await measure(page), vp, slug);
    await shot(page, `${slug}-${vp.name}`);
  }
  await page.setViewportSize({ width: DESKTOP.width, height: DESKTOP.height });
}

async function gotoAuth(page: Page, route: string, heading: string) {
  await page.goto(`${AUTH}${route}`);
  await expect(page.getByRole('heading', { name: heading })).toBeVisible({ timeout: 30_000 });
  // Interactive render can re-create inputs just after the SSR pass; let it settle before typing.
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** Fills a field and re-fills until it sticks (the interactive render can wipe an early fill). */
async function fillStable(page: Page, name: string, value: string) {
  const field = page.getByRole('textbox', { name, exact: true });
  await expect(async () => {
    await field.fill(value);
    await page.waitForTimeout(250);
    await expect(field).toHaveValue(value, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

async function enterOtp(page: Page, code: string) {
  for (let i = 0; i < 6; i++) {
    await page.getByRole('textbox', { name: `Digit ${i + 1} of 6` }).fill(code[i]);
  }
}

// ── AC10: cache-bust ─────────────────────────────────────────────────────────────────────────────
test.describe('PR 587 AC10 stylesheet cache-bust', () => {
  test('AC10 login HTML links app.css and tailwindui.css with ?v=<content hash> that matches the served file', { tag: '@critical' }, async ({ page, request }) => {
    for (const route of ['/auth/login', '/auth/register', '/auth/forgot-password']) {
      const res = await request.get(`${AUTH}${route}`);
      expect(res.status(), `${route} status`).toBe(200);
      const html = await res.text();
      for (const file of ['css/tailwindui.css', 'css/app.css']) {
        const m = html.match(new RegExp(`<link[^>]+href="(${file.replace('.', '\\.')}\\?v=([A-Za-z0-9_-]+))"`));
        expect(m, `${route}: <link> for ${file} carries ?v=<hash>`).not.toBeNull();
        const [, href, v] = m!;
        expect(v.length, `${file} hash length`).toBeGreaterThanOrEqual(8);
        // The hash must be the file's own: SHA-256 of the served bytes, first 8 bytes, base64url (StaticAssetVersion).
        const css = await request.get(`${AUTH}/${href}`);
        expect(css.status(), `${href} is served`).toBe(200);
        expect(css.headers()['content-type'] ?? '', `${href} content type`).toContain('text/css');
        const expected = createHash('sha256').update(await css.body()).digest().subarray(0, 8).toString('base64url');
        expect(v, `${file}: ?v= equals the content hash of the served stylesheet`).toBe(expected);
        // An unversioned link must not remain alongside the versioned one.
        expect(html.includes(`href="${file}"`), `${route}: no unversioned ${file} link`).toBe(false);
      }
      // tailwindui.css still precedes app.css (app.css overrides the bundle).
      expect(html.indexOf('css/tailwindui.css')).toBeLessThan(html.indexOf('css/app.css'));
    }

    // The browser actually requests the versioned URLs.
    const cssRequests: string[] = [];
    page.on('request', (r) => { if (/\/css\/(app|tailwindui)\.css/.test(r.url())) cssRequests.push(r.url()); });
    await gotoAuth(page, '/auth/login', 'Sign in to your account');
    expect(cssRequests.some((u) => /\/css\/app\.css\?v=/.test(u)), `browser loads versioned app.css: ${cssRequests.join(', ')}`).toBe(true);
    expect(cssRequests.some((u) => /\/css\/tailwindui\.css\?v=/.test(u)), 'browser loads versioned tailwindui.css').toBe(true);
    expect(cssRequests.filter((u) => /\/css\/(app|tailwindui)\.css$/.test(u)), 'no unversioned stylesheet request').toEqual([]);
  });

  test('AC10 before/after: a stale app.css (simulated) loses the card; the live versioned one keeps it', async ({ page }) => {
    // AFTER: live head.
    await page.setViewportSize({ width: DESKTOP.width, height: DESKTOP.height });
    await gotoAuth(page, '/auth/login', 'Sign in to your account');
    expectLayout(await measure(page), DESKTOP, 'login (after, versioned css)');
    await shot(page, 'ac10-after-login-desktop-1440');

    // BEFORE (simulated): the browser's stale v1 app.css lacks the v2 utilities. Serve a stylesheet with none of them,
    // only for the unversioned URL the base build links, so the versioned URL would have escaped the stale copy.
    const ctx = await page.context().browser()!.newContext({ ignoreHTTPSErrors: true, viewport: { width: DESKTOP.width, height: DESKTOP.height } });
    const before = await ctx.newPage();
    await before.route(/\/css\/app\.css(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '/* simulated stale v1 app.css */' }));
    await before.goto(`${AUTH}/auth/login`);
    await expect(before.getByRole('heading', { name: 'Sign in to your account' })).toBeVisible({ timeout: 30_000 });
    const stale = await measure(before);
    mkdirSync(EV, { recursive: true });
    await before.screenshot({ path: path.join(EV, 'pr587-ac10-before-simulated-stale-app-css-desktop-1440.png'), fullPage: true });
    // The oracle detects the ticket's broken state: the form stretches past the 480 px column.
    expect(stale.card.width, `simulated stale css: card ${stale.card.width} px stretches full width`).toBeGreaterThan(600);
    await ctx.close();
  });
});

// ── AC1 / AC2 / AC5: sign-in steps ──────────────────────────────────────────────────────────────
test.describe('PR 587 sign-in layout', () => {
  test('AC1 AC3 AC5 identifier step: centred 400–480 px card on desktop/tablet, padded full width on phones', { tag: '@critical' }, async ({ page }) => {
    await gotoAuth(page, '/auth/login', 'Sign in to your account');
    const m = await measure(page);
    expect(m.card.variant).toBe('plain');
    await sweep(page, 'login', 'Sign in to your account');
  });

  test('AC2 identifier step: label, field and Continue line up in the card at desktop and mobile', async ({ page }) => {
    await gotoAuth(page, '/auth/login', 'Sign in to your account');
    for (const vp of [DESKTOP, VIEWPORTS[1], MOBILE]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      await expectAligned(page, 'WhatsApp Number or Email', 'Continue', `login @ ${vp.name}`);
      // The heading is centred over the same column (no centred heading over a left-pinned form).
      const h = (await page.getByRole('heading', { name: 'Sign in to your account' }).boundingBox())!;
      const body = (await page.locator('[data-auth-body]').boundingBox())!;
      expect(Math.abs((h.x + h.width / 2) - (body.x + body.width / 2)), `login @ ${vp.name}: heading centred over the form`).toBeLessThanOrEqual(3);
      const footer = (await page.locator('[data-auth-footer]').boundingBox())!;
      expect(footer.x, `login @ ${vp.name}: footer inside the card column`).toBeGreaterThanOrEqual(body.x - 1);
      expect(footer.x + footer.width).toBeLessThanOrEqual(body.x + body.width + 1);
    }
  });

  test('AC1 AC2 AC5 password step (login-form): centred card, fields and Sign in aligned', { tag: '@critical' }, async ({ page }) => {
    await gotoAuth(page, `/auth/login-form?username=${encodeURIComponent('qa587.layout@testenv.local')}`, 'Sign in to your account');
    await expect(page.getByRole('textbox', { name: 'Password', exact: true })).toBeVisible();
    await sweep(page, 'password', 'Sign in to your account');
    for (const vp of [DESKTOP, MOBILE]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      await expectAligned(page, 'Password', 'Sign in', `password @ ${vp.name}`);
    }
  });

  test('AC4 AC5 forgot-password identifier step uses the same centred card', async ({ page }) => {
    await gotoAuth(page, '/auth/forgot-password', 'Reset your password');
    await sweep(page, 'forgot', 'Reset your password');
    await expectAligned(page, 'WhatsApp Number or Email', 'Continue', 'forgot @ desktop-1440');
  });

  test('AC4 AC5 sign-up (register) uses the same centred card', async ({ page }) => {
    await gotoAuth(page, '/auth/register', 'Create your account');
    await sweep(page, 'register', 'Create your account');
  });

  test('AC4 AC5 AC7 forgot-password one-time code screen, then an invalid code: card holds', async ({ page }) => {
    await gotoAuth(page, '/auth/forgot-password', 'Reset your password');
    await fillStable(page, 'WhatsApp Number or Email', NOBODY);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Check WhatsApp' })).toBeVisible({ timeout: 30_000 });
    await sweep(page, 'forgot-otp', 'Check WhatsApp');

    // AC7: an invalid code shows the error bar and the card neither moves nor overflows.
    await enterOtp(page, '111111');
    await page.locator('[data-action="verify-code"]').click();
    await expect(page.locator('[data-auth-body] [role="alert"]')).toBeVisible({ timeout: 20_000 });
    await sweep(page, 'forgot-otp-invalid-code', 'Check WhatsApp');
  });

  test('AC6 long identifier and password do not break the card or overflow', async ({ page }, testInfo) => {
    const longEmail = `${'qa587longidentifier'.repeat(8)}@${'averyveryverylongdomain'.repeat(3)}.testenv.local`;
    const longPhone = `+92${'3001234567'.repeat(8)}`;
    await gotoAuth(page, '/auth/login', 'Sign in to your account');
    for (const [slug, value] of [['long-email', longEmail], ['long-phone', longPhone]] as const) {
      await fillStable(page, 'WhatsApp Number or Email', value);
      for (const vp of [DESKTOP, MOBILE]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(150);
        expectLayout(await measure(page), vp, `login ${slug}`);
        await shot(page, `ac6-login-${slug}-${vp.name}`);
      }
      // Continue: either a validation error under the field, or (unknown identifier) sign-up with the value locked in.
      // Wherever it lands, the long value must stay inside the card.
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page.locator('[data-auth-body] [role="alert"], [data-auth-body] [aria-invalid="true"]').first()
        .or(page.getByRole('heading', { name: 'Create your account' }))
        .or(page.getByRole('textbox', { name: 'Password', exact: true }))).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(300);
      testInfo.annotations.push({ type: `AC6 ${slug} after Continue`, description: `${new URL(page.url()).pathname} — "${(await page.getByRole('heading').first().textContent())?.trim()}"` });
      for (const vp of [DESKTOP, MOBILE]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(150);
        const heading = await page.getByRole('heading').first().textContent();
        expectLayout(await measure(page), vp, `after Continue with ${slug} ("${heading?.trim()}")`);
        await shot(page, `ac6-login-${slug}-after-continue-${vp.name}`);
      }
      await page.goto(`${AUTH}/auth/login`);
      await expect(page.getByRole('heading', { name: 'Sign in to your account' })).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    // Password step: long username (disabled field) plus a long password.
    await gotoAuth(page, `/auth/login-form?username=${encodeURIComponent(longEmail)}`, 'Sign in to your account');
    const pwd = page.getByRole('textbox', { name: 'Password', exact: true });
    const longPassword = 'Qa!'.padEnd(256, 'x9');
    await expect(async () => {
      await pwd.fill(longPassword);
      await page.waitForTimeout(250);
      await expect(pwd).toHaveValue(longPassword, { timeout: 500 });
    }).toPass({ timeout: 15_000 });
    for (const vp of [DESKTOP, MOBILE]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      expectLayout(await measure(page), vp, 'password step, long username + password');
      await shot(page, `ac6-password-long-${vp.name}`);
    }
  });

  test('AC4 AC5 AC7 sign-up → verify-whatsapp one-time code screen; invalid code then 000000', async ({ page }) => {
    // Throwaway account (letters-only names: AuthApp rejects digits in names).
    const phone = `03${randomInt(40, 50)}587${String(randomInt(0, 10_000)).padStart(4, '0')}`;
    const email = `qa587-reg+${letters(6)}@testenv.local`;
    const password = `Qa!${letters(10)}9A`;
    await gotoAuth(page, '/auth/register', 'Create your account');
    await fillStable(page, 'First Name', 'Qalayout');
    await fillStable(page, 'Last Name', 'Owner');
    await fillStable(page, 'WhatsApp Number', phone);
    await fillStable(page, 'Email Address (optional)', email);
    await fillStable(page, 'Password', password);
    await fillStable(page, 'Confirm Password', password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Verify your (WhatsApp number|email)/ })).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toMatch(/^\/auth\/verify-(whatsapp|email)$/);
    const heading = (await page.getByRole('heading', { name: /Verify your/ }).textContent())!.trim();
    await sweep(page, 'verify-otp', heading);

    await enterOtp(page, '111111');
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page.locator('[data-auth-body] [role="alert"], [data-auth-body] [aria-invalid="true"]').first()).toBeVisible({ timeout: 20_000 });
    await sweep(page, 'verify-otp-invalid-code', heading);

    // The real code moves on (the register-verify OTP path of AC9).
    for (let i = 0; i < 6; i++) await page.getByRole('textbox', { name: `Digit ${i + 1} of 6` }).fill('');
    await enterOtp(page, OTP);
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page.getByRole('heading', { name: heading })).toHaveCount(0, { timeout: 30_000 });
    await shot(page, 'verify-otp-accepted-next-screen-desktop-1440');
  });
});

// ── AC8: language / RTL ──────────────────────────────────────────────────────────────────────────
test('AC8 AuthApp has no language or RTL switch (lang="en", no dir="rtl") — Not testable', async ({ page }) => {
  await gotoAuth(page, '/auth/login', 'Sign in to your account');
  expect(await page.locator('html').getAttribute('lang')).toBe('en');
  expect(await page.locator('[dir="rtl"]').count()).toBe(0);
  await expect(page.getByRole('button', { name: /urdu|اردو|language/i })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: /language/i })).toHaveCount(0);
});
