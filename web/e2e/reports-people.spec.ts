import { expect, lastWeek, test } from './fixtures';

const LONG = ['Rosalind Achterberg-Vance', 'Maximiliana Oyelaran-Whitcombe', 'Tomasz Ellery', 'Ines Halvorsen'];

test('the payroll table fits a desktop window without scrolling sideways', async ({ someone, adminPerson }) => {
  const week = lastWeek();
  const ids: string[] = [];
  for (const n of LONG) {
    const p = await someone(n.split(' ')[0].toLowerCase());
    ids.push(p.id);
    await p.api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '17:00'));
  }
  const { page } = await adminPerson();
  // Real-length names, as a directory gives them.
  await page.route('**/api/v1/reports/payroll**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    // Everyone in the report, including other tests' people, gets a real-length name.
    (body.rows ?? []).forEach((row: { person: { id: string; name: string } }, n: number) => {
      const i = ids.indexOf(row.person.id);
      row.person.name = LONG[i >= 0 ? i : n % LONG.length];
    });
    await route.fulfill({ response, json: body });
  });
  for (const width of [1180, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/reports?day=${week.day(0)}`);
    const scroller = page.locator('table').last().locator('..');
    await expect(scroller.getByText(LONG[1]).first()).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth), `at ${width}px`).toBe(0);
    // The tabs' underline must not make the tab bar scroll up and down.
    const tabs = page.getByRole('navigation', { name: 'Reports' });
    expect(
      await tabs.evaluate((el) => el.scrollHeight <= el.clientHeight || getComputedStyle(el).overflowY === 'hidden'),
      `tabs at ${width}px`,
    ).toBe(true);
    if (width === 1440) await page.screenshot({ path: '/tmp/timeclock-reports-tabs.png' });
    // A name sits on the same line as the rest of its row.
    // A row with no note under the name ("Clock running"), which would sit the name above center.
    const row = page
      .getByRole('row')
      .filter({ hasText: LONG[0] })
      .filter({ hasNotText: /running|pending/i })
      .first();
    const name = await row.getByRole('button', { name: LONG[0] }).boundingBox();
    const hours = await row.getByRole('cell').nth(1).boundingBox();
    if (!name || !hours) throw new Error('no row');
    expect(Math.abs(name.y + name.height / 2 - (hours.y + hours.height / 2)), `at ${width}px`).toBeLessThan(3);
  }
  // On a phone the table scrolls instead, and names keep a readable width rather than a letter per line.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/reports?day=${week.day(0)}`);
  const name = page.getByRole('row').filter({ hasText: LONG[0] }).first().getByRole('button', { name: LONG[0] });
  const box = await name.boundingBox();
  if (!box) throw new Error('no name');
  expect(box.width).toBeGreaterThan(120);
  // At most three lines, as a long double-barrelled name takes; a letter per line runs to dozens.
  expect(box.height).toBeLessThan(64);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('people in payroll and exceptions open their profile, and the sheet opens from its status', async ({
  someone,
  adminPerson,
}) => {
  const week = lastWeek();
  const ada = await someone('ada');
  await ada.api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '17:00'));
  await ada.api.post('/time-off', { from: week.day(3), to: week.day(3), hours: 8, kind: 'vacation' });
  const { page } = await adminPerson();

  await page.goto(`/reports?day=${week.day(0)}`);
  const row = page.getByRole('row').filter({ hasText: ada.name });
  await row.getByRole('button', { name: ada.name }).hover();
  await expect(page.getByText(ada.email)).toBeVisible();
  await page.mouse.move(0, 0);
  await row.getByRole('link', { name: `Open the timesheet of ${ada.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/timesheet\\?.*person=${ada.id}`));

  await page.goto(`/reports?tab=exceptions&day=${week.day(0)}`);
  const group = page.locator('section').filter({ has: page.getByRole('button', { name: ada.name }) });
  await group.getByRole('button', { name: ada.name }).hover();
  await expect(page.getByText(ada.email)).toBeVisible();
});

test("the project report groups by person, with each person's hours by project", async ({ someone, adminPerson }) => {
  const week = lastWeek();
  const wren = await someone('wren');
  await wren.api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '17:00'));
  await wren.api.entry('Meetings', week.at(1, '09:00'), week.at(1, '11:00'));
  const otis = await someone('otis');
  await otis.api.entry('Acme / Support', week.at(2, '09:00'), week.at(2, '13:00'));
  const { page } = await adminPerson();

  await page.goto(`/reports?tab=projects&from=${week.day(0)}&to=${week.day(4)}`);
  await page.getByRole('group', { name: 'Group by' }).getByRole('button', { name: 'Person' }).click();
  await expect(page).toHaveURL(/by=person/);
  await expect(page.getByRole('columnheader', { name: 'Person, project' })).toBeVisible();

  // Each person heads their own group, with their total, and their projects under them.
  const group = page.locator('tbody').filter({ has: page.getByRole('rowheader', { name: wren.name, exact: true }) });
  await expect(group.getByRole('row').first()).toContainText('10.00');
  const platform = group.getByRole('row').filter({ hasText: 'Platform' });
  await expect(platform).toContainText('Acme');
  await expect(platform).toContainText('Billable');
  await expect(platform).toContainText('8.00');
  await expect(group.getByRole('row').filter({ hasText: 'Meetings' })).toContainText('2.00');
  await expect(group).not.toContainText('Support');
  const other = page.locator('tbody').filter({ has: page.getByRole('rowheader', { name: otis.name, exact: true }) });
  await expect(other.getByRole('row').filter({ hasText: 'Support' })).toContainText('4.00');

  // The choice is kept in the address, and Project puts the report back.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Person' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Project' }).click();
  await expect(page).not.toHaveURL(/by=person/);
  await expect(page.getByRole('columnheader', { name: 'Customer, project, person' })).toBeVisible();
});

test('report hours read as hours and minutes when chosen, and the choice is kept', async ({ someone, adminPerson }) => {
  const week = lastWeek();
  const ivy = await someone('ivy');
  await ivy.api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '10:25'));
  await ivy.api.entry('Meetings', week.at(1, '09:00'), week.at(1, '11:30'));
  const { page } = await adminPerson();

  await page.goto(`/reports?tab=projects&by=person&from=${week.day(0)}&to=${week.day(4)}`);
  const group = page.locator('tbody').filter({ has: page.getByRole('rowheader', { name: ivy.name, exact: true }) });
  const platform = group.getByRole('row').filter({ hasText: 'Platform' });
  const choice = page.getByRole('group', { name: 'Show hours as' });
  // Decimal, as payroll takes it, until someone chooses otherwise.
  await expect(choice.getByRole('button', { name: 'Decimal' })).toHaveAttribute('aria-pressed', 'true');
  await expect(platform).toContainText('1.42');

  await choice.getByRole('button', { name: 'h:mm' }).click();
  await expect(platform).toContainText('1:25');
  await expect(group.getByRole('row').filter({ hasText: 'Meetings' })).toContainText('2:30');
  await expect(group.getByRole('row').first()).toContainText('3:55');

  // Kept in this browser, and Decimal puts it back.
  await page.reload();
  await expect(platform).toContainText('1:25');
  await choice.getByRole('button', { name: 'Decimal' }).click();
  await expect(platform).toContainText('1.42');
});
