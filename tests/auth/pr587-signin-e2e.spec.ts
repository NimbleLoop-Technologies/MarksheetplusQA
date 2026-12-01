/**
 * PR 587 (ClickUp z94x8ef64a) prod sign-in layout hotfix — AC9: sign-in still completes end to end.
 *
 * School owner (throwaway campus), invited staff member on that campus, and the seeded Family App parent
 * (sign-in only), all through the shared AuthApp. The one-time code screen is exercised for real via
 * forgot-password on the throwaway owner (code 000000). One wrong password on the throwaway owner covers AC7.
 *
 * Local stack only (newCampusOwner, Mongo for the invite token). Serial; ~20 auth calls per run.
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { LoginPage } from '../../pages/LoginPage';
import { newCampusOwner, type CampusOwner } from '../../fixtures/campus-owner';
import { addStaffWithContacts, inviteAndAccept, letters, mobile549 } from '../../fixtures/access-roles';

const WEB = process.env.QA_BASE_URL ?? 'https://localhost:64736';
const FAMILY = process.env.QA_FAMILY_URL ?? 'https://localhost:64700';
const AUTH = process.env.QA_AUTH_URL ?? 'https://localhost:64704';
const OTP = process.env.QA_OTP ?? '000000';
const EV = process.env.QA_EVIDENCE_DIR ?? path.join(__dirname, '..', '..', 'test-results', 'evidence-pr587');

test.describe.configure({ mode: 'serial' });

let owner: CampusOwner;
let staff: { email: string; password: string };

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
  owner = await newCampusOwner('qa587');
  const email = `qa587-staff+${letters(6)}@testenv.local`;
  const row = await addStaffWithContacts(owner.api, { first: 'Qa', phone: mobile549(), email });
  const accepted = await inviteAndAccept(owner.api, row.id, email);
  staff = { email, password: accepted.password };
});

// AC11 on the AuthApp screens these flows pass through.
const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errs: string[] = [];
  pageErrors.set(page, errs);
  page.on('pageerror', (e) => { if (page.url().startsWith(new URL(AUTH).origin)) errs.push(String(e)); });
  page.on('response', (r) => { if (r.status() >= 500 && r.url().startsWith(new URL(AUTH).origin)) errs.push(`${r.request().method()} ${r.url()} → ${r.status()}`); });
});
test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page), 'AC11: no page error / 5xx on the AuthApp').toEqual([]);
});

async function shot(page: Page, name: string) {
  mkdirSync(EV, { recursive: true });
  await page.screenshot({ path: path.join(EV, `pr587-${name}.png`), fullPage: true });
}

async function cardBox(page: Page) {
  return page.evaluate(() => {
    const c = document.querySelector('[data-auth-card]')!.getBoundingClientRect();
    return { left: c.left, right: c.right, width: c.width, vw: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth };
  });
}

async function expectSignedInto(page: Page, origin: string) {
  await page.waitForURL((u) => u.origin === origin && !u.pathname.startsWith('/authentication') && !u.pathname.startsWith('/auth/'), { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Sign in to your account' })).toHaveCount(0);
}

test('AC9 AC7 school owner: one wrong password keeps the card intact, then sign-in completes', { tag: '@critical' }, async ({ page }) => {
  const { identifier, password } = owner.credentials();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(WEB + '/');
  const login = new LoginPage(page);
  await login.expectLoaded();
  expect(new URL(page.url()).origin, 'WebApp hands sign-in to the AuthApp').toBe(new URL(AUTH).origin);

  // AC7: wrong password (one attempt on a throwaway account — never the seeded owner).
  await page.getByRole('textbox', { name: 'WhatsApp Number or Email' }).fill(identifier);
  await page.getByRole('button', { name: 'Continue' }).click();
  const pwd = page.getByRole('textbox', { name: 'Password', exact: true });
  const wrong = `Wrong!${randomBytes(6).toString('base64url')}`;
  await expect(async () => {
    await pwd.fill(wrong);
    await page.waitForTimeout(300);
    await expect(pwd).toHaveValue(wrong, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid password. Please try again.')).toBeVisible({ timeout: 20_000 });
  for (const vp of [{ n: 'desktop-1280', w: 1280, h: 800 }, { n: 'mobile-375', w: 375, h: 667 }]) {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await page.waitForTimeout(150);
    const b = await cardBox(page);
    expect(b.scroll, `wrong password @ ${vp.n}: no horizontal scroll`).toBeLessThanOrEqual(b.vw + 1);
    expect(Math.abs(b.left - (b.vw - b.right)), `wrong password @ ${vp.n}: card centred`).toBeLessThanOrEqual(2);
    if (vp.w >= 640) expect(b.width, `wrong password @ ${vp.n}: 440 px column`).toBeLessThanOrEqual(482);
    await shot(page, `ac7-wrong-password-${vp.n}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Correct password on the same form.
  await expect(async () => {
    await pwd.fill(password);
    await page.waitForTimeout(300);
    await expect(pwd).toHaveValue(password, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectSignedInto(page, new URL(WEB).origin);
  await expect(page.locator('[data-shell-user-menu]').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'ac9-owner-signed-in-webapp');
});

test('AC9 invited staff member signs in to the school app through the AuthApp', { tag: '@critical' }, async ({ page }) => {
  await page.goto(WEB + '/');
  await new LoginPage(page).signIn(staff.email, staff.password);
  await expectSignedInto(page, new URL(WEB).origin);
  await expect(page.locator('[data-shell-user-menu]').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'ac9-staff-signed-in-webapp');
});

test('AC9 seeded Family App parent signs in through the same AuthApp (sign-in only)', { tag: '@critical' }, async ({ page }) => {
  const email = process.env.QA_PARENT_EMAIL;
  const password = process.env.QA_PARENT_PASSWORD;
  test.skip(!email || !password, 'QA_PARENT_EMAIL / QA_PARENT_PASSWORD not set');
  await page.goto(FAMILY + '/');
  const login = new LoginPage(page);
  await login.expectLoaded();
  expect(new URL(page.url()).origin, 'FamilyApp hands sign-in to the AuthApp').toBe(new URL(AUTH).origin);
  const b = await cardBox(page);
  expect(Math.abs(b.left - (b.vw - b.right)), 'family sign-in card centred').toBeLessThanOrEqual(2);
  expect(b.width, 'family sign-in card is the 440 px column').toBeLessThanOrEqual(482);
  await shot(page, 'ac9-family-login-card');
  await login.signIn(email!, password!);
  await expectSignedInto(page, new URL(FAMILY).origin);
  await shot(page, 'ac9-family-signed-in');
});

test('AC9 AC4 one-time code screen end to end: forgot-password with 000000 reaches the new-password step and resets', async ({ page }) => {
  const { identifier } = owner.credentials();
  await page.goto(`${AUTH}/auth/forgot-password`);
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  const field = page.getByRole('textbox', { name: 'WhatsApp Number or Email', exact: true });
  await expect(async () => {
    await field.fill(identifier);
    await page.waitForTimeout(250);
    await expect(field).toHaveValue(identifier, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check WhatsApp' })).toBeVisible({ timeout: 30_000 });
  for (let i = 0; i < 6; i++) await page.getByRole('textbox', { name: `Digit ${i + 1} of 6` }).fill(OTP[i]);
  await page.locator('[data-action="verify-code"]').click();
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible({ timeout: 30_000 });
  const b = await cardBox(page);
  expect(Math.abs(b.left - (b.vw - b.right)), 'new-password card centred').toBeLessThanOrEqual(2);
  expect(b.width, 'new-password card is the 440 px column').toBeLessThanOrEqual(482);
  await shot(page, 'ac9-forgot-otp-accepted-new-password');

  const next = `Qa!${randomBytes(9).toString('base64url')}9a`;
  for (const name of ['New Password', 'Confirm Password']) {
    const f = page.getByRole('textbox', { name, exact: true });
    await expect(async () => {
      await f.fill(next);
      await page.waitForTimeout(250);
      await expect(f).toHaveValue(next, { timeout: 500 });
    }).toPass({ timeout: 15_000 });
  }
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Password reset' })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'ac9-forgot-password-reset-done');
});
