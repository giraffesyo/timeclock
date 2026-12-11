import { type Browser, expect, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';
import { drag, hourPoint } from './fixtures';

// Holidays are the workspace's, so these run in host organizations of their own.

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

/** How a day reads in the list of holidays to come: the day of the week, the date, the year. */
const listed = (day: DateTime) => day.toFormat('ccc, LLL d, yyyy');

test('the weeks ahead open without planned time, showing the days off on them, and take no time', async ({
  browser,
}) => {
  const org = workspaceKey('look-ahead');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  const { settings } = await api(ada, 'get', '/me');
  expect(settings.plannedTime).toBe('off');
  // Two weeks out: wholly ahead, whatever today is.
  const monday = DateTime.now().setZone(settings.timezone).startOf('week').plus({ weeks: 2 });
  const day = (n: number) => monday.plus({ days: n }).toISODate() as string;
  await api(admin, 'post', '/holidays', { name: 'Founders Day', days: [{ day: day(1) }] });

  await ada.goto('/timeclock/');
  const shown = () => new URL(ada.url()).searchParams.get('day');
  await ada.getByRole('button', { name: 'Next week' }).click();
  await expect.poll(shown).not.toBeNull();
  const once = shown();
  await ada.getByRole('button', { name: 'Next week' }).click();
  await expect.poll(shown).not.toBe(once);

  // The holiday is there as on any week, with its hours under the date.
  const tuesday = monday.plus({ days: 1 });
  const heads = ada.getByRole('group', { name: /^Tuesday, / });
  await expect(heads).toHaveAccessibleName(/^Tuesday, .*: 0h 0m\. 8h off: Founders Day$/);
  await expect(heads.locator('.wk-off-total-holiday')).toHaveText('8h off');
  await expect(
    ada.getByRole('list', { name: `Days off on ${tuesday.toFormat('cccc, LLLL d')}` }).getByRole('listitem'),
  ).toHaveText(/Founders Day\s*Company holiday/);

  // Every day of it is still closed: a drag opens nothing.
  await expect(ada.locator('.wk-future')).toHaveCount(7);
  await drag(ada, await hourPoint(ada, 0, 11, 0, 24), await hourPoint(ada, 0, 13, 0, 24));
  await expect(ada.getByRole('dialog')).toHaveCount(0);

  // This week is one step back.
  await ada.getByRole('button', { name: 'This week' }).click();
  await expect.poll(shown).toBeNull();
});

test('the Time off page lists the holidays to come for everyone, soonest first', async ({ browser }) => {
  const org = workspaceKey('upcoming-holidays');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  const { settings } = await api(ada, 'get', '/me');
  const now = DateTime.now().setZone(settings.timezone);
  const next = now.startOf('week').plus({ weeks: 1 });
  const iso = (day: DateTime) => day.toISODate() as string;
  // Added out of order; one is over, and one began yesterday and runs on.
  await api(admin, 'post', '/holidays', { name: 'Harvest Break', days: [{ day: iso(next.plus({ weeks: 3 })) }] });
  await api(admin, 'post', '/holidays', {
    name: 'Founders Day',
    days: [{ day: iso(next.plus({ days: 1 })) }, { day: iso(next.plus({ days: 2 })), hours: 4 }],
  });
  await api(admin, 'post', '/holidays', { name: 'Midwinter', days: [{ day: iso(next.minus({ weeks: 2 })) }] });
  await api(admin, 'post', '/holidays', {
    name: 'Thaw',
    days: [{ day: iso(now.minus({ days: 1 })) }, { day: iso(now.plus({ days: 1 })) }],
  });

  const holidays = (page: Page) =>
    page.locator('section', { has: page.getByRole('heading', { name: 'Holidays', exact: true }) });
  await ada.goto('/timeclock/time-off');
  const panel = holidays(ada);
  await expect(panel).toContainText('Everyone with holiday pay is paid these hours without recording time off.');
  // The one that's over is left out; each stands by its days, with its hours where they aren't a day's.
  const rows = panel.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('p')).toHaveText([
    'Thaw',
    `${listed(now.minus({ days: 1 }))} · ${listed(now.plus({ days: 1 }))}`,
  ]);
  await expect(rows.nth(1).locator('p')).toHaveText([
    'Founders Day',
    `${listed(next.plus({ days: 1 }))} · ${listed(next.plus({ days: 2 }))} (4 h)`,
  ]);
  await expect(rows.nth(2).locator('p')).toHaveText(['Harvest Break', listed(next.plus({ weeks: 3 }))]);

  // Someone who isn't an admin only reads; an admin can go on to change them.
  await expect(panel.getByRole('link')).toHaveCount(0);
  await admin.goto('/timeclock/time-off');
  await holidays(admin).getByRole('link', { name: 'Manage holidays' }).click();
  await expect(admin).toHaveURL(/\/timeclock\/settings$/);
  await expect(
    admin.locator('section', { has: admin.getByRole('heading', { name: 'Company holidays' }) }).getByText('Thaw'),
  ).toBeVisible();
});

test('time off over a company holiday takes only the hours the holiday doesn’t pay', async ({ browser }) => {
  const org = workspaceKey('request-holidays');
  const admin = await as(browser, 'admin@host.test', org);
  const ada = await as(browser, 'ada@host.test', org);
  const { settings } = await api(ada, 'get', '/me');
  const now = DateTime.now().setZone(settings.timezone);
  const next = now.startOf('week').plus({ weeks: 1 });
  const iso = (day: DateTime) => day.toISODate() as string;
  // How a day reads in the request's own words: the year only when it isn't this one.
  const said = (day: DateTime) =>
    day.year === now.year ? day.toFormat('ccc, LLL d') : day.toFormat('ccc, LLL d, yyyy');
  // Founders Day pays all of Tuesday and half of Wednesday; Repair Day all of Saturday.
  const founders = next.plus({ days: 1 });
  const wednesday = founders.plus({ days: 1 });
  const saturday = next.plus({ days: 5 });
  await api(admin, 'post', '/holidays', {
    name: 'Founders Day',
    days: [{ day: iso(founders) }, { day: iso(wednesday), hours: 4 }],
  });
  await api(admin, 'post', '/holidays', { name: 'Repair Day', days: [{ day: iso(saturday) }] });
  const foundersDays = `Founders Day (${said(founders)} – ${said(wednesday)})`;

  await ada.goto('/timeclock/time-off');
  const preview = ada.locator('form p[aria-live="polite"]');
  const submit = ada.getByRole('button', { name: /^(Request|Record) time off$/ });
  await ada.getByLabel('First day').fill(iso(next));
  await ada.getByLabel('Last day').fill(iso(next));
  await expect(preview).toHaveText('1 day × 8 h = 8 h of Vacation');

  // Over the holiday, the time off is what the holiday leaves: Monday's 8h and Wednesday's other 4h.
  await ada.getByLabel('Last day').fill(iso(wednesday));
  await expect(preview).toHaveText(
    `2 days, 12 h of Vacation · Founders Day pays the other 12 h (${said(founders)} – ${said(wednesday)})`,
  );
  // The Saturday's holiday isn't among the days while weekends are left out; with them, both are named.
  await ada.getByLabel('Last day').fill(iso(saturday));
  await expect(preview).toHaveText(
    `4 days, 28 h of Vacation · 1 weekend day skipped · Founders Day pays the other 12 h (${said(founders)} – ${said(wednesday)})`,
  );
  await ada.getByLabel('Include Saturdays and Sundays').check();
  await expect(preview).toHaveText(
    `4 days, 28 h of Vacation · Company holidays pay the other 20 h: ${foundersDays} and Repair Day (${said(saturday)})`,
  );

  // A day the holiday pays all of leaves nothing to record.
  await ada.getByLabel('First day').fill(iso(founders));
  await ada.getByLabel('Last day').fill(iso(founders));
  await expect(preview).toHaveText('Company holidays already pay these hours, so there’s nothing to record.');
  await expect(submit).toBeDisabled();

  // Sent, the week records just what the preview said.
  await ada.getByLabel('First day').fill(iso(next));
  await ada.getByLabel('Last day').fill(iso(saturday));
  await submit.click();
  await expect(ada.getByRole('status')).toHaveText(/^4 days \(28 h\) (requested|recorded)\./);
  const { timeOff } = await api(ada, 'get', `/time-off?from=${iso(next)}&to=${iso(saturday)}`);
  expect(timeOff.map((t: { day: string; hours: number }) => [t.day, t.hours])).toEqual([
    [iso(next), 8],
    [iso(wednesday), 4],
    [iso(next.plus({ days: 3 })), 8],
    [iso(next.plus({ days: 4 })), 8],
  ]);
});
