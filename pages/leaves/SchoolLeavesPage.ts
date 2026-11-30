import { expect, type Locator, type Page } from '@playwright/test';

/**
 * School WebApp: Classrooms → Leaves (/classrooms/leaves, PR 559). Pending view by default; "All applications"
 * (?view=all) lists decided ones too. Hooks from ClassManagement/Leaves: data-leaves, data-view, data-leave-status
 * (Pending|Approved|Rejected), data-leave-dates, data-leave-reason, data-leave-rejection, data-action=approve, the row
 * menu "Actions for <name>" -> menuitem Reject (data-action=reject), and the reject modal's data-action=confirm-reject.
 */
export class SchoolLeavesPage {
  readonly root: Locator;
  readonly heading: Locator;
  readonly showAll: Locator;
  readonly showPending: Locator;
  readonly table: Locator;
  readonly rejectDialog: Locator;
  readonly rejectReason: Locator;
  readonly confirmReject: Locator;
  readonly approveDialog: Locator;
  readonly toasts: Locator;
  /** Cycle 2 (92983036): server-side student-name search (GET /leaves/paged?search=), "No matches" state, Clear search. */
  readonly search: Locator;
  readonly noMatches: Locator;
  readonly clearSearch: Locator;

  constructor(private readonly page: Page) {
    this.root = page.locator('[data-leaves]');
    this.heading = page.getByRole('main').getByRole('heading', { level: 1 });
    this.showAll = page.locator('[data-action=show-all]');
    this.showPending = page.locator('[data-action=show-pending]');
    this.table = page.locator('[data-leaves-table]');
    this.rejectDialog = page.getByRole('dialog', { name: 'Reject leave' });
    this.rejectReason = this.rejectDialog.getByRole('textbox', { name: 'Reason' });
    this.confirmReject = this.rejectDialog.locator('[data-action=confirm-reject]');
    this.approveDialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: /^Approve leave for / });
    this.toasts = page.getByRole('region', { name: 'Notifications' });
    this.search = page.getByPlaceholder('Search by student name');
    this.noMatches = page.locator('[data-leaves-no-matches]');
    this.clearSearch = page.locator('[data-action=clear-search]');
  }

  /** The table's empty state by its title ("No leave applications waiting" / "No leave applications yet"). */
  emptyTitle(title: string): Locator {
    return this.table.getByText(title, { exact: true });
  }

  async goto(view: 'pending' | 'all' = 'pending') {
    await this.page.goto(view === 'all' ? '/classrooms/leaves?view=all' : '/classrooms/leaves');
    await this.expectLoaded(view);
  }

  async expectLoaded(view: 'pending' | 'all' = 'pending') {
    await expect(this.root).toBeVisible({ timeout: 60_000 });
    await expect(this.root).toHaveAttribute('data-view', view);
    await expect(this.table.getByRole('table')).toBeVisible({ timeout: 30_000 });
  }

  row(studentName: string): Locator {
    return this.table.getByRole('row').filter({ hasText: studentName });
  }

  async approve(studentName: string) {
    const row = this.row(studentName);
    await row.getByRole('button', { name: `Approve leave for ${studentName}` }).click();
    const dialog = this.page.getByRole('dialog', { name: `Approve leave for ${studentName}?` }).or(this.page.getByRole('alertdialog', { name: `Approve leave for ${studentName}?` }));
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Approve leave', exact: true }).click();
  }

  async openReject(studentName: string) {
    await this.row(studentName).getByRole('button', { name: `Actions for ${studentName}` }).click();
    await this.page.getByRole('menuitem', { name: 'Reject' }).click();
    await expect(this.rejectDialog).toBeVisible();
  }

  /** The Classrooms rail entry; the pending-leave count is drawn on it (Leaves is a client tab under Classrooms). */
  classroomsRailLink(): Locator {
    return this.page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: /^Classrooms/ });
  }
}
