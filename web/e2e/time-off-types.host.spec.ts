import { type Browser, expect, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';

// Time off types are the workspace's, and other tests rely on the ones every
// workspace starts with, so this runs in a host organization of its own.

async function as(browser: Browser, email: string, org: string): Promise<Page> {
  const context = await browser.newContext({
    extraHTTPHeaders: { 'X-Example-User': email, 'X-Example-Org': org },
    colorScheme: 'light',
  });
  return context.newPage();
}

const api = async (page: Page, method: 'get' | 'post' | 'put', path: string, data?: unknown) => {
  const res = await page.request[method](`/timeclock/api/v1${path}`, data === undefined ? undefined : { data });
  if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
  return res.json();
};

test('an admin adds a Health day paid as sick time, people record it, and archiving it keeps its name', async ({
  browser,
}) => {
  const org = workspaceKey('types');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  const { settings } = await api(ada, 'get', '/me');
  const monday = DateTime.now().setZone(settings.timezone).startOf('week').minus({ weeks: 1 });
  const day = (n: number) => monday.plus({ days: n }).toISODate() as string;

  // A workspace starts with Vacation, paid as PTO, and Sick. The admin adds one paid as sick time.
  await admin.goto('/timeclock/settings');
  const panel = admin.locator('section', { has: admin.getByRole('heading', { name: 'Time off types' }) });
  await expect(panel.getByRole('listitem')).toHaveText([/^Vacation\s*Paid as PTO/, /^Sick\s*Paid as Sick/]);
  await panel.getByRole('button', { name: 'Add type' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Add a time off type' });
  await dialog.getByLabel('Name').fill('Health day');
  await dialog.getByRole('group', { name: 'Paid as' }).getByRole('button', { name: 'Sick' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole('listitem').filter({ hasText: 'Health day' })).toContainText('Paid as Sick');

  // Ada chooses it from the three the workspace offers. The form starts from one time to
  // another; All day hides the times and records a full day without them.
  await ada.goto('/timeclock/time-off');
  await ada.getByLabel('Type').selectOption({ label: 'Health day' });
  await ada.getByLabel('First day').fill(day(1));
  await ada.getByLabel('Last day').fill(day(1));
  const time = ada.getByRole('group', { name: 'Time per day' });
  await expect(time.getByRole('checkbox', { name: 'All day' })).not.toBeChecked();
  await expect(time.getByLabel('Start time')).toHaveValue('09:00');
  await expect(time.getByLabel('End time')).toHaveValue('17:00');
  await expect(time).toContainText('8 h');
  await time.getByRole('checkbox', { name: 'All day' }).check();
  await expect(time.getByLabel('Start time')).toHaveCount(0);
  await expect(time).toContainText('8 h');
  await ada.getByRole('button', { name: 'Request time off' }).click();
  await expect(ada.getByRole('main')).toContainText('1 day (8 h) requested');
  const [health] = (await api(ada, 'get', `/time-off?from=${day(1)}&to=${day(1)}`)).timeOff;
  expect(health).toMatchObject({ typeName: 'Health day', kind: 'sick', status: 'pending', hours: 8 });
  expect(health.startTime).toBeUndefined();

  // Approved, payroll pays it as sick time.
  await api(admin, 'post', `/time-off/${health.id}/decision`, { approve: true });
  expect(await api(ada, 'get', `/timesheet?day=${day(1)}`)).toMatchObject({ sick: 8, vacation: 0 });

  // Part of a day is from one time to another, which shows its hours: 25 minutes is what payroll reads as 0.42 h.
  await ada.getByLabel('Type').selectOption({ label: 'Health day' });
  await ada.getByLabel('First day').fill(day(2));
  await ada.getByLabel('Last day').fill(day(2));
  await time.getByRole('checkbox', { name: 'All day' }).uncheck();
  await time.getByLabel('Start time').fill('09:00');
  await time.getByLabel('End time').fill('09:25');
  await expect(time).toContainText('0.42 h');
  await expect(ada.getByRole('main')).toContainText('1 day × 0.42 h = 0.42 h of Health day');
  await ada.getByRole('button', { name: 'Request time off' }).click();
  await expect(ada.getByRole('main')).toContainText('1 day (0.42 h) requested');
  const [short] = (await api(ada, 'get', `/time-off?from=${day(2)}&to=${day(2)}`)).timeOff;
  expect(short).toMatchObject({ typeName: 'Health day', hours: 0.42, startTime: '09:00', endTime: '09:25' });
  // Time off that ends before it starts is refused before anything is sent.
  await time.getByLabel('End time').fill('08:00');
  await expect(ada.getByRole('main')).toContainText('Choose when the time off starts and ends');
  await expect(ada.getByRole('button', { name: 'Request time off' })).toBeDisabled();

  // Once used, a type keeps how it's paid.
  await admin.reload();
  await panel.getByRole('button', { name: 'Edit Health day' }).click();
  const edit = admin.getByRole('dialog', { name: 'Edit Health day' });
  await expect(edit).toContainText('Time off of this type is recorded, so this can’t change.');
  await expect(edit.getByRole('group', { name: 'Paid as' })).toHaveCount(0);
  await edit.getByRole('button', { name: 'Cancel' }).click();

  // Archived, it isn't offered for new time off, and what was recorded keeps its name.
  await panel.getByRole('button', { name: 'Archive Health day' }).click();
  await expect(panel.getByRole('listitem').filter({ hasText: 'Health day' })).toContainText('Archived');
  await ada.reload();
  await expect(ada.getByRole('group', { name: 'Type' }).getByRole('button')).toHaveText(['Vacation', 'Sick']);
  const [kept] = (await api(ada, 'get', `/time-off?from=${day(1)}&to=${day(1)}`)).timeOff;
  expect(kept).toMatchObject({ typeName: 'Health day', kind: 'sick' });
});

test('a removed Health day can be replaced with Vacation without reloading', async ({ browser }) => {
  const org = workspaceKey('replace-day');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  await api(admin, 'post', '/time-off-types', { name: 'Health day', paysAs: 'sick' });
  const { settings } = await api(ada, 'get', '/me');
  const day = DateTime.now().setZone(settings.timezone).startOf('week').plus({ weeks: 1 }).toISODate() as string;

  await ada.goto('/timeclock/time-off');
  const type = ada.getByLabel('Type');
  const submit = ada.getByRole('button', { name: 'Request time off' });
  const upcoming = ada.locator('section', { has: ada.getByRole('heading', { name: 'Upcoming' }) });
  const form = ada.locator('main form');
  await type.selectOption({ label: 'Health day' });
  await ada.getByLabel('First day').fill(day);
  await ada.getByLabel('Start time').fill('09:00');
  await ada.getByLabel('End time').fill('15:00');
  await submit.click();
  await expect(upcoming.getByRole('listitem')).toContainText('Health day');
  await expect(form.getByRole('status')).toContainText('1 day (6 h) requested');

  await submit.click();
  await expect(form.getByRole('alert')).toContainText('Time off is already recorded');
  await upcoming.getByRole('button', { name: /^Remove / }).click();
  await ada.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(upcoming).toContainText('No time off coming up');
  await expect(form.getByRole('alert')).toHaveCount(0);

  await type.selectOption({ label: 'Vacation' });
  await submit.click();
  await expect(form.getByRole('status')).toContainText('1 day (6 h) requested');
  await expect(upcoming.getByRole('listitem')).toContainText('Vacation');
  await expect(upcoming.getByRole('listitem')).toContainText('9:00 AM – 3:00 PM');
  expect((await api(ada, 'get', `/time-off?from=${day}&to=${day}`)).timeOff).toMatchObject([
    { typeName: 'Vacation', day, hours: 6, startTime: '09:00', endTime: '15:00' },
  ]);
  await type.selectOption({ label: 'Health day' });
  await expect(form.getByRole('status')).toHaveCount(0);
});

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`leave paid outside the export is tracked on the timesheet but in neither PTO nor sick on ${device}`, async ({
    browser,
  }, testInfo) => {
    const org = workspaceKey('leave');
    const admin = await as(browser, 'admin@host.test', org);
    const ada = await as(browser, 'ada@host.test', org);
    if (mobile) {
      await admin.setViewportSize({ width: 390, height: 844 });
      await ada.setViewportSize({ width: 390, height: 844 });
    }
    const { settings, person } = await api(ada, 'get', '/me');
    const monday = DateTime.now().setZone(settings.timezone).startOf('week').minus({ weeks: 1 });
    const day = (n: number) => monday.plus({ days: n }).toISODate() as string;

    await admin.goto('/timeclock/settings');
    const panel = admin.locator('section', { has: admin.getByRole('heading', { name: 'Time off types' }) });
    await panel.getByRole('button', { name: 'Add type' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Add a time off type' });
    await dialog.getByLabel('Name').fill('Extended leave');
    const outside = dialog.getByRole('group', { name: 'Paid as' }).getByRole('button', { name: 'Outside export' });
    await outside.click();
    await expect(outside).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog).toContainText('under a payroll policy of its own');
    // Its color fades in; capture once it has.
    await admin.waitForTimeout(300);
    await admin.screenshot({ path: `/tmp/timeclock-separate-type-${device}.png` });
    await testInfo.attach(`Time off type paid outside the export ${device}`, {
      path: `/tmp/timeclock-separate-type-${device}.png`,
      contentType: 'image/png',
    });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('listitem').filter({ hasText: 'Extended leave' })).toContainText('Outside the export');

    // Two days of it, approved: tracked on the timesheet, in neither column, nor the export.
    const { types } = await api(ada, 'get', '/time-off-types');
    const leave = types.find((t: { name: string }) => t.name === 'Extended leave');
    const recorded = (await api(ada, 'post', '/time-off', { typeId: leave.id, from: day(1), to: day(2), hours: 8 }))
      .timeOff;
    for (const t of recorded) await api(admin, 'post', `/time-off/${t.id}/decision`, { approve: true });
    expect(await api(ada, 'get', `/timesheet?day=${day(1)}`)).toMatchObject({
      separateTimeOff: 16,
      vacation: 0,
      sick: 0,
    });
    const csv = await (await admin.request.get(`/timeclock/api/v1/reports/payroll.csv?day=${day(1)}&all=true`)).text();
    const row = csv.split('\n').find((line) => line.includes(person.name.split(' ').at(-1)));
    expect(row?.split(',').slice(-2)).toEqual(['0.00', '0.00']);

    await ada.goto(`/timeclock/timesheet?day=${day(1)}`);
    const tuesday = ada.locator('tr', { has: ada.locator(`button[aria-controls="day-${day(1)}"]`) });
    await expect(tuesday).toContainText('8 h off, outside export');
    await ada.screenshot({ path: `/tmp/timeclock-separate-timesheet-${device}.png` });
    await testInfo.attach(`Timesheet with leave outside the export ${device}`, {
      path: `/tmp/timeclock-separate-timesheet-${device}.png`,
      contentType: 'image/png',
    });
  });
}
