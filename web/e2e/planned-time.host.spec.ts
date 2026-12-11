import { type Browser, expect, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';
import { column, drag, hourPoint } from './fixtures';

// Planned time is a workspace setting, and every other test relies on the
// future being closed, so this runs in a host organization of its own.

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

test('planned time is closed until an admin allows it, then shows as planned and counts once it passes', async ({
  browser,
}) => {
  const org = workspaceKey('planned');
  const admin = await as(browser, 'admin@host.test', org);
  const project = await api(admin, 'post', '/projects', { name: 'Fieldwork', billable: false });
  const ada = await as(browser, 'ada@host.test', org);
  const { settings } = await api(ada, 'get', '/me');
  const zone: string = settings.timezone;
  // A shift next week: wholly ahead, whatever the time now.
  const shift = DateTime.now().setZone(zone).plus({ days: 7 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
  const entry = (start: DateTime, end: DateTime) => ({
    projectId: project.id,
    note: 'Planned shift',
    startedAt: start.toUTC().toISO(),
    endedAt: end.toUTC().toISO(),
  });

  // Off: the server refuses it. The week ahead opens all the same, for the
  // days off already on it, but takes no time.
  const refused = await ada.request.post('/timeclock/api/v1/entries', { data: entry(shift, shift.plus({ hours: 2 })) });
  expect(refused.status()).toBe(422);
  await ada.goto('/timeclock/');
  await ada.getByRole('button', { name: 'Next week' }).click();
  await expect(ada).toHaveURL(/day=/);
  await expect(ada.locator('.wk-future')).toHaveCount(7);
  await drag(ada, await hourPoint(ada, 0, 11, 0, 24), await hourPoint(ada, 0, 13, 0, 24));
  await expect(ada.getByRole('dialog')).toHaveCount(0);

  // An admin allows it in Settings.
  await admin.goto('/timeclock/settings');
  const level = admin.getByRole('combobox', { name: 'Planned time' });
  await expect(level).toHaveValue('off');
  await expect(admin.getByText('Time can be recorded up to now, not ahead.')).toBeVisible();
  await level.selectOption({ label: 'Up to a year ahead' });
  await expect(admin.getByText(/up to a year out, such as a scheduled shift/)).toBeVisible();
  await admin.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await api(admin, 'get', '/me')).settings.plannedTime).toBe('year');

  // Now it's accepted, up to a year out and no further.
  await api(ada, 'post', '/entries', entry(shift, shift.plus({ hours: 2 })));
  const far = DateTime.now().setZone(zone).plus({ days: 400 });
  const tooFar = await ada.request.post('/timeclock/api/v1/entries', { data: entry(far, far.plus({ hours: 1 })) });
  expect(tooFar.status()).toBe(422);

  // Now the week ahead takes time, and the shift shows as planned, not as worked.
  await ada.goto('/timeclock/');
  await ada.getByRole('button', { name: 'Next week' }).click();
  await expect(ada).toHaveURL(/day=/);
  const block = ada.locator('.tl-planned');
  await expect(block).toHaveCount(1);
  await expect(block.getByRole('button', { name: /^Edit Planned: Planned shift, Fieldwork/ })).toBeVisible();
  await expect(ada.locator('.wk-future')).toHaveCount(0);
  await expect(ada.getByRole('group', { name: /, and 2h 0m planned$/ })).toBeVisible();
  await expect(ada.getByText('+2h 0m planned')).toBeVisible();
  // Worked time doesn't include it.
  await expect(ada.getByText('Week total').locator('..')).toContainText('0h 0m');

  // The list says so, and why.
  await ada.getByRole('button', { name: 'List' }).click();
  const badge = ada.getByRole('button', { name: 'Planned', exact: true });
  await expect(badge).toHaveAccessibleDescription(/^Hasn’t happened yet/);
  // One tooltip serves the page: let any other close before hovering the badge.
  await ada.mouse.move(0, 0);
  await expect(ada.locator('#global-tooltip')).toBeHidden();
  await badge.hover();
  await expect(ada.locator('#global-tooltip')).toContainText('Hasn’t happened yet');

  // The timesheet steps ahead too, to where the shift's period is.
  await ada.goto('/timeclock/timesheet');
  await expect(ada.getByRole('button', { name: 'Next pay period' })).toBeEnabled();
});

test('same-day planned time runs to midnight and no further', async ({ browser }) => {
  const org = workspaceKey('planned-today');
  const admin = await as(browser, 'admin@host.test', org);
  const project = await api(admin, 'post', '/projects', { name: 'Fieldwork', billable: false });
  const ada = await as(browser, 'ada@host.test', org);
  const zone: string = (await api(ada, 'get', '/me')).settings.timezone;

  await admin.goto('/timeclock/settings');
  await admin.getByRole('combobox', { name: 'Planned time' }).selectOption({ label: 'Later the same day' });
  await expect(admin.getByText(/rest of their day, up to midnight/)).toBeVisible();
  await admin.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await api(admin, 'get', '/me')).settings.plannedTime).toBe('today');

  const midnight = DateTime.now().setZone(zone).plus({ days: 1 }).startOf('day');
  const entry = (start: DateTime, end: DateTime) => ({
    projectId: project.id,
    note: 'Rest of the shift',
    startedAt: start.toUTC().toISO(),
    endedAt: end.toUTC().toISO(),
  });
  // The rest of today is open, up to midnight.
  const start = DateTime.max(DateTime.now().setZone(zone), midnight.minus({ hours: 1 }));
  await api(ada, 'post', '/entries', entry(start, midnight));
  // Tomorrow isn't, and neither does tomorrow on the calendar: the week ahead opens to look at,
  // but its days take no time.
  const tomorrow = await ada.request.post('/timeclock/api/v1/entries', {
    data: entry(midnight.plus({ hours: 9 }), midnight.plus({ hours: 10 })),
  });
  expect(tomorrow.status()).toBe(422);
  await ada.goto('/timeclock/');
  await ada.getByRole('button', { name: 'Next week' }).click();
  await expect(ada.locator('.wk-future')).toHaveCount(7);
});

test('planned time drags into another day ahead and keeps its length', async ({ browser }) => {
  const org = workspaceKey('planned-drag');
  const admin = await as(browser, 'admin@host.test', org);
  const project = await api(admin, 'post', '/projects', { name: 'Fieldwork', billable: false });
  const { settings } = await api(admin, 'get', '/me');
  await api(admin, 'put', '/settings', { ...settings, plannedTime: 'year' });
  const ada = await as(browser, 'ada@host.test', org);
  const zone: string = (await api(ada, 'get', '/me')).settings.timezone;
  // Next week's Monday: wholly ahead, whatever the time now.
  const monday = DateTime.now().setZone(zone).startOf('week').plus({ weeks: 1 });
  const shift = await api(ada, 'post', '/entries', {
    projectId: project.id,
    note: 'Planned shift',
    startedAt: monday.set({ hour: 10 }).toUTC().toISO(),
    endedAt: monday.set({ hour: 12 }).toUTC().toISO(),
  });

  await ada.goto(`/timeclock/?day=${monday.toISODate()}`);
  await expect(column(ada, 0).locator('.tl-planned')).toHaveCount(1);
  // The whole day is drawn; grab the middle of the shift and drop it on Wednesday afternoon.
  await drag(ada, await hourPoint(ada, 0, 11, 0, 24), await hourPoint(ada, 2, 15, 0, 24));
  await expect(column(ada, 0).locator('[data-entry]')).toHaveCount(0);
  await expect(column(ada, 2).locator('.tl-planned')).toHaveCount(1);
  const wednesday = monday.plus({ days: 2 });
  await expect
    .poll(async () => {
      const { entries } = await api(ada, 'get', `/entries?from=${monday.toISODate()}&to=${wednesday.toISODate()}`);
      return entries.map((e: { id: string; startedAt: string; endedAt: string }) => [
        e.id,
        Date.parse(e.startedAt),
        Date.parse(e.endedAt),
      ]);
    })
    .toEqual([[shift.id, wednesday.set({ hour: 14 }).toMillis(), wednesday.set({ hour: 16 }).toMillis()]]);
});
