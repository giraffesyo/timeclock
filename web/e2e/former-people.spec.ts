import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';

/** Opens a People row's menu and chooses an item; a scroll closes the menu, so it retries. */
async function choose(page: Page, row: Locator, item: string) {
  await row.scrollIntoViewIfNeeded();
  await expect(async () => {
    await row.getByRole('cell').first().click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click({ timeout: 1000 });
  }).toPass();
}

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`an admin adds a former employee in People on ${device}`, async ({ adminPerson }, testInfo) => {
    const { page, api } = await adminPerson();
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const name = `Rowan Left ${suffix}`;
    const email = `left-${suffix}@e2e.test`;

    await page.goto('/people');
    await page.getByRole('button', { name: 'Add former employee' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a former employee' });
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Email').fill(email.toUpperCase());
    await dialog.getByLabel('Started, period 1').fill('2019-04-01');
    await dialog.getByLabel('Last day, period 1').fill('2023-08-31');
    await expect(dialog).toContainText('out of payroll, Team and exceptions');
    const path = testInfo.outputPath(`Add a former employee ${device}.png`);
    await page.screenshot({ path });
    await testInfo.attach(`Add a former employee ${device}`, { path, contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    const toast = page.getByText(`${name} added as a former employee.`);
    await expect(toast).toBeVisible();
    // On mobile the notification can overlap the filter menu until it expires.
    if (mobile) {
      await page.mouse.move(0, 0);
      await expect(toast).toBeHidden({ timeout: 10000 });
    }

    // Inactive from the start, keyed by their email.
    const added = (await api.get('/people')).people.find((p: { id: string }) => p.id === email);
    expect(added).toMatchObject({ name, email, active: false });
    expect(added.employment).toEqual([{ started: '2019-04-01', lastDay: '2023-08-31' }]);

    // Hidden from People until the filter shows former employees; then dimmed.
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: 'admin' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Filter' }).click();
    await page
      .getByRole('menu')
      .getByRole('menuitem', { name: /^Former employees/ })
      .click({ scroll: 'none' });
    await page
      .getByRole('menu')
      .getByRole('menuitemcheckbox', { name: /^Show former employees \(\d+\)$/ })
      .click({ scroll: 'none' });
    // A checkbox row leaves its menu open, and Escape closes a submenu first.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(row).toHaveClass(/opacity-60/);
    if (!mobile) await expect(row).toContainText('Inactive');

    // Not twice.
    await page.getByRole('button', { name: 'Add former employee' }).click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Email').fill(email);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toContainText('Someone in People already has that email.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    // An admin renames them, such as to their full name. A fresh page, so the toast is gone.
    const fullName = `Rowan Ashby ${suffix}`;
    await page.reload();
    // The filter stays on. The People panel alone, as it shows them.
    await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
    const peoplePath = testInfo.outputPath(`People with former employees shown ${device}.png`);
    await page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Everyone' }) })
      .screenshot({ path: peoplePath, animations: 'disabled' });
    await testInfo.attach(`People with former employees shown ${device}`, {
      path: peoplePath,
      contentType: 'image/png',
    });
    await choose(page, page.getByRole('row').filter({ hasText: name }), 'Edit settings…');
    const edit = page.getByRole('dialog', { name: `Edit ${name}` });
    await expect(edit.getByLabel('Name')).toHaveValue(name);
    await edit.getByLabel('Name').fill(fullName);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.waitForTimeout(300);
    const renamePath = testInfo.outputPath(`Rename a person ${device}.png`);
    await page.screenshot({ path: renamePath });
    await testInfo.attach(`Rename a person ${device}`, { path: renamePath, contentType: 'image/png' });
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: fullName })).toBeVisible();
    const renamed = (await api.get('/people')).people.find((p: { id: string }) => p.id === email);
    expect(renamed).toMatchObject({ name: fullName, nameSetHere: true, active: false });
    expect(renamed.employment).toEqual([{ started: '2019-04-01', lastDay: '2023-08-31' }]);
  });
}
