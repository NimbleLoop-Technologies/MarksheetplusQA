import { expect, type Locator, type Page } from '@playwright/test';

/**
 * FamilyApp: Leave (/leaves, PR 559). The page lists the household's requests; "Apply for leave" opens a drawer
 * with a child combobox, one radio card per school the child is at (label = school, description = class), two
 * dd/MM/yyyy dates and a reason. Hooks from Pages/Leaves.razor: data-family-leaves, data-leave-list,
 * data-leave-request=<id>, data-leave-status=<0|1|2>, data-leave-sent, data-leave-form-error, data-leave-reply.
 */
export class FamilyLeavesPage {
  readonly root: Locator;
  readonly heading: Locator;
  readonly applyButton: Locator;
  readonly drawer: Locator;
  readonly child: Locator;
  readonly schoolGroup: Locator;
  readonly schoolHint: Locator;
  readonly firstDay: Locator;
  readonly lastDay: Locator;
  readonly reason: Locator;
  readonly send: Locator;
  readonly cancel: Locator;
  readonly sentAlert: Locator;
  readonly formError: Locator;
  readonly list: Locator;
  readonly empty: Locator;

  constructor(private readonly page: Page) {
    this.root = page.locator('[data-family-leaves]');
    this.heading = page.getByRole('heading', { name: 'Leave', level: 1 });
    this.applyButton = page.getByRole('button', { name: 'Apply for leave' }).and(page.locator('[data-action=apply-leave]'));
    this.drawer = page.getByRole('dialog', { name: 'Apply for leave' });
    this.child = this.drawer.getByRole('combobox', { name: 'Child' });
    this.schoolGroup = this.drawer.locator('[data-leave-school]');
    this.schoolHint = this.drawer.locator('[data-leave-school-hint]');
    this.firstDay = this.drawer.getByRole('combobox', { name: 'First day' });
    this.lastDay = this.drawer.getByRole('combobox', { name: 'Last day' });
    this.reason = this.drawer.getByRole('textbox', { name: 'Reason' });
    this.send = page.getByRole('button', { name: 'Send request' });
    this.cancel = page.locator('[data-action=cancel-leave]');
    this.sentAlert = page.locator('[data-leave-sent]');
    this.formError = page.locator('[data-leave-form-error]');
    this.list = page.locator('[data-leave-list]');
    this.empty = page.locator('[data-leaves-empty]');
  }

  async goto() {
    await this.page.goto('/leaves');
    await this.expectLoaded();
  }

  async expectLoaded() {
    await expect(this.root).toBeVisible({ timeout: 60_000 });
    await expect(this.heading).toBeVisible();
    // Loaded = list, empty state, or no-children state; the skeleton is aria-busy.
    await expect(this.root.locator('[aria-busy=true]')).toHaveCount(0, { timeout: 30_000 });
  }

  async openForm() {
    await this.applyButton.click();
    await expect(this.drawer).toBeVisible();
  }

  async pickChild(name: string) {
    await this.child.click();
    await this.child.fill(name.split(' ')[0]);
    await this.page.getByRole('option', { name, exact: true }).click();
    await expect(this.child).toHaveValue(name);
  }

  /** The radio card for a school (its accessible name is the school name; the class is its description). */
  school(schoolName: string): Locator {
    return this.drawer.getByRole('radio', { name: new RegExp(`^${schoolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
  }

  /** The text of each school card under the School legend, e.g. ["Quota x School - Main Play Group (A)"]. */
  async schoolCards(): Promise<string[]> {
    const radios = this.schoolGroup.getByRole('radio');
    const n = await radios.count();
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = await radios.nth(i).getAttribute('id');
      const card = this.schoolGroup.locator(`label[for="${id}"]`).or(radios.nth(i).locator('xpath=ancestor::label[1]')).first();
      out.push(((await card.count()) ? await card.innerText() : await radios.nth(i).locator('xpath=..').innerText()).replace(/\s+/g, ' ').trim());
    }
    return out;
  }

  async fillDates(fromDdMmYyyy: string, toDdMmYyyy: string) {
    await this.firstDay.fill(fromDdMmYyyy);
    await this.firstDay.press('Tab');
    await this.lastDay.fill(toDdMmYyyy);
    await this.lastDay.press('Tab');
  }

  /** The field error under a control: the library renders it as the input's accessible description. */
  fieldError(control: Locator): Locator {
    return control.locator('xpath=ancestor::*[contains(@class,"flex") or contains(@class,"grid")][1]').getByText(/./).last();
  }

  request(requestId: string): Locator {
    return this.page.locator(`[data-leave-request="${requestId}"]`);
  }

  status(requestId: string): Locator {
    return this.request(requestId).locator('[data-leave-status]');
  }
}
