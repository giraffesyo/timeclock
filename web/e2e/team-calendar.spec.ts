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
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await cell.click();
      const dialog = page.getByRole('dialog', { name: label, exact: true });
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
