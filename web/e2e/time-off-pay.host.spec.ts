import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';

// Holidays are the workspace's, so this runs in a host organization of its own.

async function as(browser: Browser, email: string, org: string): Promise<Page> {
  const context = await browser.newContext({
    extraHTTPHeaders: { 'X-Example-User': email, 'X-Example-Org': org },
    colorScheme: 'light',
  });
  return context.newPage();
}

const api = async (page: Page, method: 'get' | 'post', path: string, data?: unknown) => {
  const res = await page.request[method](`/timeclock/api/v1${path}`, data === undefined ? undefined : { data });
  if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
  return res.json();
};

/** Opens a People row's menu and chooses an item; a scroll closes the menu, so it retries. */
async function choose(page: Page, row: Locator, item: string) {
  await row.scrollIntoViewIfNeeded();
  await expect(async () => {
    await row.getByRole('cell').first().click({ button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click({ timeout: 1000 });
  }).toPass();
}

test('someone without holiday or time off pay still records time off, tracked but not paid', async ({
  browser,
}, testInfo) => {
  const org = workspaceKey('time-off-pay');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  const { settings, person } = await api(ada, 'get', '/me');
  const monday = DateTime.now().setZone(settings.timezone).startOf('week').minus({ weeks: 1 });
  const day = (n: number) => monday.plus({ days: n }).toISODate() as string;
  const dayList = (n: number) =>
    ada.getByRole('list', { name: `Days off on ${monday.plus({ days: n }).toFormat('cccc, LLLL d')}` });
  const head = (n: number) =>
    ada.getByRole('group', { name: new RegExp(`^${monday.plus({ days: n }).toFormat('cccc')}, `) });
  const shot = async (page: Page, name: string) => {
    const path = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await testInfo.attach(name, { path, contentType: 'image/png' });
  };

  // Monday a holiday, Tuesday a day of vacation, approved, and Wednesday three hours worked.
  await api(admin, 'post', '/holidays', { name: 'Founders Day', days: [{ day: day(0) }] });
  for (const t of (await api(ada, 'post', '/time-off', { kind: 'vacation', from: day(1), to: day(1), hours: 8 }))
    .timeOff) {
    await api(admin, 'post', `/time-off/${t.id}/decision`, { approve: true });
  }
  const project = await api(admin, 'post', '/projects', { name: 'Platform', billable: false });
  const wednesday = monday.plus({ days: 2 });
  await api(ada, 'post', '/entries', {
    projectId: project.id,
    startedAt: wednesday.set({ hour: 9 }).toUTC().toISO(),
    endedAt: wednesday.set({ hour: 12 }).toUTC().toISO(),
  });

  // Paid for both, the week counts them.
  const weekTotal = ada.getByText('Week total').locator('..');
  await ada.goto(`/timeclock/?day=${day(1)}`);
  await expect(weekTotal).toContainText('19h 0m');
  await expect(weekTotal).toContainText('incl. 16h off');

  // An admin turns both off for Ada, as for someone hourly whose rate covers them.
  await admin.goto('/timeclock/people');
  const row = admin.getByRole('row').filter({ has: admin.getByRole('checkbox', { name: `Select ${person.name}` }) });
  await choose(admin, row, 'Edit settings…');
  const edit = admin.getByRole('dialog', { name: `Edit ${person.name}` });
  await edit.getByRole('combobox', { name: 'Holiday pay' }).selectOption({ label: 'Not paid' });
  await edit.getByRole('combobox', { name: 'Time off pay' }).selectOption({ label: 'Not paid' });
  await expect(edit).toContainText('Without it, the time off they record is tracked but not paid.');
  await shot(admin, 'People time off pay');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toHaveCount(0);
  const saved = (await api(admin, 'get', '/people')).people.find((p: { id: string }) => p.id === person.id);
  expect(saved).toMatchObject({ timeOffPay: false, timeOffPayOverride: false, holidayPay: false });

  // Her vacation is still on her timesheet, tracked apart from what's paid.
  expect(await api(ada, 'get', `/timesheet?day=${day(1)}`)).toMatchObject({
    regular: 3,
    vacation: 0,
    sick: 0,
    holiday: 0,
    unpaidTimeOff: 8,
  });
  await ada.goto(`/timeclock/timesheet?day=${day(1)}`);
  const tuesday = ada.locator('tr', { has: ada.locator(`button[aria-controls="day-${day(1)}"]`) });
  await expect(tuesday).toContainText('8 h off, not paid');
  await expect(tuesday.getByRole('cell').nth(2)).toHaveText('0.00');
  await shot(ada, 'Timesheet with unpaid time off');

  // The week counts only what she's paid for, and still shows each day off, marked.
  await ada.goto(`/timeclock/?day=${day(1)}`);
  await expect(weekTotal).toContainText('3h 0m');
  await expect(weekTotal).not.toContainText('off');
  await expect(dayList(1).getByRole('listitem')).toHaveText(/Vacation\s*8 h · Not paid/);
  await expect(dayList(0).getByRole('listitem')).toHaveText(/Founders Day\s*Holiday · Not paid/);
  await expect(head(1)).toContainText('0h 0m');
  await expect(head(1)).not.toContainText('off');
  await shot(ada, 'Week with unpaid days off');

  // Payroll sees what's tracked but not paid.
  await admin.goto(`/timeclock/reports?tab=payroll&day=${day(1)}`);
  await expect(admin.getByRole('row', { name: new RegExp(person.name) })).toContainText('8 h time off, not paid');
});
