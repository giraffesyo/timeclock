import { DateTime } from 'luxon';
import { expect, type Person, test } from './fixtures';

test('employees and approvers can switch to Who’s out and browse by month', async ({ me, someone, manages }) => {
  const boss = await someone('boss');
  await manages(boss, me);
  const today = DateTime.fromISO((await me.api.get('/me')).today).setLocale('en-US');
  await me.page.setViewportSize({ width: 390, height: 844 });
  for (const [page, path, label] of [
    [me.page, '/time-off', 'My time off'],
    [boss.page, '/team', 'Approvals'],
  ] as const) {
    await page.goto(path);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const month = (offset: number) =>
      page.getByRole('heading', { name: today.plus({ months: offset }).toFormat('MMMM yyyy') });
    await expect(button(label)).toHaveAttribute('aria-pressed', 'true');
    await button('Who’s out').click();
    await expect(button('Who’s out')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(label)).toHaveAttribute('aria-pressed', 'false');
    await expect(month(0)).toBeVisible();
    await button('Next month').click();
    await expect(month(1)).toBeVisible();
    await button('This month').click();
    await expect(month(0)).toBeVisible();
    await button('Previous month').click();
    await expect(month(-1)).toBeVisible();
    await button(label).click();
    await expect(page).toHaveURL(path);
    await expect(button(label)).toHaveAttribute('aria-pressed', 'true');
  }
});

test('consecutive days share a bar until a gap, status change or new week, but open separately', async ({
  me,
  admin,
}, testInfo) => {
  const monday = DateTime.fromISO('2087-06-14')
    .setLocale('en-US')
    .plus({ months: testInfo.workerIndex })
    .startOf('week');
  const day = (offset: number) => monday.plus({ days: offset });
  const request = (from: number, to: number, hours: number) =>
    me.api.post('/time-off', {
      from: day(from).toISODate(),
      to: day(to).toISODate(),
      kind: 'vacation',
      hours,
      weekends: true,
    });
  await request(0, 0, 8);
  await request(1, 1, 4);
  await request(3, 3, 8);
  const { timeOff } = await request(4, 7, 8);
  for (const item of timeOff) await admin.post(`/time-off/${item.id}/decision`, { approve: true });

  const { page } = me;
  await page.goto(`/time-off?view=calendar&month=${monday.toFormat('yyyy-MM')}`);
  const bars = page.locator('[aria-hidden=true] .dayoff');
  await expect(bars).toHaveCount(4);
  await expect(bars.first().getByText('4 h')).toBeVisible();
  const layout = () =>
    bars.evaluateAll((elements) =>
      elements.map((bar) => {
        const { x, width } = bar.getBoundingClientRect();
        const week = bar.parentElement?.getBoundingClientRect();
        if (!week) throw new Error('Missing calendar week');
        const column = week.width / 7;
        return [
          Math.round((x - week.x) / column),
          Math.round(width / column),
          bar.classList.contains('dayoff-pending'),
        ];
      }),
    );
  const spans = [
    [0, 2, true],
    [3, 1, true],
    [4, 3, false],
    [0, 1, false],
  ];
  expect(await layout()).toEqual(spans);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await layout()).toEqual(spans);
  for (const [offset, hours] of [8, 4].entries()) {
    const label = day(offset).toLocaleString(DateTime.DATE_HUGE);
    await page.getByRole('button', { name: `${label}, ${me.name} (Pending)`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label, exact: true });
    await expect(dialog.getByRole('listitem')).toContainText(`${hours} h`);
    await page.keyboard.press('Escape');
  }
});

test('right-click preselects a day and records a range without leaving the calendar', async ({ me }) => {
  const { page } = me;
  const from = '2086-06-10';
  const to = '2086-06-12';
  const url = '/time-off?view=calendar&month=2086-06';
  await page.goto(url);
  const cell = (day: string) => page.locator(`button:has(time[datetime="${day}"])`);
  await cell(from).click({ button: 'right' });
  const dialog = page.getByRole('dialog', { name: 'Record time off' });
  await expect(dialog.getByLabel('First day')).toHaveValue(from);
  await expect(dialog.getByLabel('Last day')).toHaveValue(from);
  await expect(dialog.getByRole('checkbox', { name: 'Include Saturdays and Sundays' })).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Vacation' }).click();
  await dialog.getByLabel('Last day').fill(to);
  await dialog.getByRole('checkbox', { name: 'All day' }).uncheck();
  await dialog.getByLabel('Start time').fill('09:00');
  await dialog.getByLabel('End time').fill('15:00');
  await expect(dialog.getByRole('group', { name: 'Time per day' })).toContainText('6 h');
  await dialog.getByRole('button', { name: 'Request time off' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(url);
  await expect(cell(from)).toHaveAccessibleName(/Pending/);
  await expect(cell(to)).toHaveAccessibleName(/Pending/);
  await cell(to).press('Shift+F10');
  await expect(dialog.getByLabel('First day')).toHaveValue(to);
  await dialog.getByRole('button', { name: 'Vacation' }).click();
  await dialog.getByRole('button', { name: 'Request time off' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Time off is already recorded');
  await page.keyboard.press('Escape');
  await expect(cell(to)).toBeFocused();
});

test('a manager can tap a weekend in Team to record their own time off', async ({ me, someone, manages }) => {
  const boss = await someone('boss', { hasTouch: true, viewport: { width: 390, height: 844 } });
  await manages(boss, me);
  const { page } = boss;
  const day = '2086-06-15';
  await page.goto('/team?view=calendar&month=2086-06');
  const cell = page.locator(`button:has(time[datetime="${day}"])`);
  await cell.tap();
  await page.getByRole('button', { name: 'Record time off' }).tap();
  const dialog = page.getByRole('dialog', { name: 'Record time off' });
  await expect(dialog.getByLabel('First day')).toHaveValue(day);
  await expect(dialog.getByLabel('Last day')).toHaveValue(day);
  await expect(dialog.getByRole('checkbox', { name: 'Include Saturdays and Sundays' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Request time off' }).tap();
  await expect(dialog).toBeHidden();
  await expect(cell).toHaveAccessibleName(new RegExp(`${boss.name} \\(Pending\\)`));
});

test('a busy day shows company-wide absences but only the leave details each viewer may see', async ({
  me,
  someone,
  manages,
  adminPerson,
}, testInfo) => {
  const boss = await someone('boss');
  const ben = await someone('ben');
  const cy = await someone('cy');
  const dee = await someone('dee');
  const admin = await adminPerson();
  await manages(boss, me, ben);
  const date = DateTime.fromISO('2083-01-12').setLocale('en-US').plus({ weeks: testInfo.workerIndex });
  const day = date.toISODate();
  const label = date.toLocaleString(DateTime.DATE_HUGE);
  const request = async (person: Person, kind: string, hours: number, approve = false) => {
    const { timeOff } = await person.api.post('/time-off', { from: day, to: day, kind, hours, weekends: true });
    if (approve) await admin.api.post(`/time-off/${timeOff[0].id}/decision`, { approve: true });
  };
  await request(me, 'vacation', 6);
  await request(ben, 'sick', 4, true);
  await request(cy, 'sick', 8, true);
  await request(dee, 'sick', 2);
  const holiday = await admin.api.post('/holidays', { name: 'Company picnic', days: [{ day, hours: 2 }] });
  try {
    await me.page.setViewportSize({ width: 390, height: 844 });
    for (const viewer of [me, boss, admin]) {
      const { page } = viewer;
      const path = viewer === me ? '/time-off' : '/team';
      await page.goto(`${path}?view=calendar&month=${date.toFormat('yyyy-MM')}`);
      await expect(page.getByRole('heading', { name: date.toFormat('MMMM yyyy') })).toBeVisible();
      const cell = page.getByRole('button', { name: new RegExp(`^${label},`) });
      const more = viewer === admin ? 2 : 1;
      await expect(cell).toHaveAccessibleName(new RegExp(`${me.name} \\(Pending\\).*\\+${more} more`));
      await expect(cell).toHaveAccessibleDescription(viewer === admin ? `${cy.name}, ${dee.name} (Pending)` : cy.name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

      const preview = page.getByRole('list', { name: label, exact: true });
      const target = viewer === admin ? cell.getByText(`+${more} more`, { exact: true }) : cell;
      await target.hover();
      await expect(preview.getByRole('listitem')).toHaveCount(more);
      await expect(preview.getByText(cy.name, { exact: true })).toBeVisible();
      await expect(preview).not.toContainText(/Sick|Vacation|8 h/);
      if (viewer === admin) {
        await expect(preview.getByRole('listitem').filter({ hasText: dee.name })).toContainText(/Pending.*2 h/);
      } else {
        await expect(preview).not.toContainText(dee.name);
      }

      if (viewer === boss) {
        await page.mouse.move(0, 0);
        await expect(preview).toBeHidden();
        const previous = date.minus({ days: 1 }).toLocaleString(DateTime.DATE_HUGE);
        await page.getByRole('button', { name: previous }).press('Tab');
        await expect(preview).toBeVisible();
        await page.keyboard.press('Enter');
      } else {
        await target.click();
      }
      const dialog = page.getByRole('dialog', { name: label, exact: true });
      await expect(preview).toBeHidden();
      const item = (name: string) => dialog.getByRole('listitem').filter({ hasText: name });
      await expect(item(holiday.name)).toContainText('Company holiday');
      await expect(item(me.name)).toContainText(/Pending.*Vacation.*6 h/);
      if (viewer === me) {
        await expect(item(ben.name)).toContainText(/Out.*4 h/);
        await expect(dialog).not.toContainText('Sick');
      } else {
        await expect(item(ben.name)).toContainText(/Confirmed.*Sick.*4 h/);
      }
      if (viewer === admin) {
        await expect(item(cy.name)).toContainText(/Confirmed.*Sick.*8 h/);
        await expect(item(dee.name)).toContainText(/Pending.*Sick.*2 h/);
      } else {
        await expect(item(cy.name)).toContainText('Out');
        await expect(item(cy.name)).not.toContainText(/Sick|8 h/);
        await expect(item(dee.name)).toHaveCount(0);
      }
    }
  } finally {
    await admin.api.delete(`/holidays/${holiday.id}`);
  }
});
