import { expect, test } from './fixtures';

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
    await dialog.getByLabel('Start date').fill('2019-04-01');
    await expect(dialog).toContainText('out of payroll, Team and exceptions');
    const path = testInfo.outputPath(`Add a former employee ${device}.png`);
    await page.screenshot({ path });
    await testInfo.attach(`Add a former employee ${device}`, { path, contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(`${name} added as a former employee.`)).toBeVisible();

    // Inactive from the start, keyed by their email.
    const added = (await api.get('/people')).people.find((p: { id: string }) => p.id === email);
    expect(added).toMatchObject({ name, email, active: false, startDate: '2019-04-01' });
    await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
    if (!mobile) await expect(page.getByRole('row').filter({ hasText: name })).toContainText('Inactive');

    // Not twice.
    await page.getByRole('button', { name: 'Add former employee' }).click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Email').fill(email);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toContainText('Someone in People already has that email.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });
}
