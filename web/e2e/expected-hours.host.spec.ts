import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';

// Expected hours are the workspace's setting, so this runs in a host organization of its own.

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

const hours = (h: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(h);

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`an ended period short of the expected hours is flagged on Team and in Exceptions on ${device}`, async ({
    browser,
  }, testInfo) => {
    const org = workspaceKey('expected');
    const admin = await as(browser, 'admin@host.test', org);
    const ada = await as(browser, 'ada@host.test', org);
    if (mobile) await admin.setViewportSize({ width: 390, height: 844 });
    const shot = async (page: Page, name: string) => {
      const path = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    };

    // A pay period that has ended, and its first four weekdays.
    const { settings, person } = await api(ada, 'get', '/me');
    const past = DateTime.now().setZone(settings.timezone).minus({ weeks: 4 }).toISODate() as string;
    const { period } = await api(ada, 'get', `/timesheet?day=${past}`);
    const weekdays: DateTime[] = [];
    for (
      let d = DateTime.fromISO(period.start, { zone: settings.timezone });
      weekdays.length < 4;
      d = d.plus({ days: 1 })
    ) {
      if (d.weekday <= 5) weekdays.push(d);
    }
    // Three days worked, and a company holiday on the fourth.
    const project = await api(admin, 'post', '/projects', { name: 'Platform', billable: false });
    for (const d of weekdays.slice(0, 3)) {
      await api(ada, 'post', '/entries', {
        projectId: project.id,
        startedAt: d.set({ hour: 9 }).toUTC().toISO(),
        endedAt: d.set({ hour: 17 }).toUTC().toISO(),
      });
    }
    await api(admin, 'post', '/holidays', { name: 'Founders Day', days: [{ day: weekdays[3]?.toISODate() }] });

    // Off until an admin sets the hours people are expected to account for.
    expect(await api(ada, 'get', `/timesheet?day=${period.start}`)).toMatchObject({ expectedHours: 0, shortHours: 0 });
    await admin.goto('/timeclock/settings');
    await admin.getByLabel('Expected hours a week').fill('40');
    await admin.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(admin.getByRole('status')).toContainText('Saved');

    // The holiday comes off what's expected; the three days worked count toward it.
    const sheet = await api(ada, 'get', `/timesheet?day=${period.start}`);
    expect(sheet.regular).toBe(24);
    expect(sheet.shortHours).toBe(sheet.expectedHours - 24);
    expect(sheet.expectedHours % 8).toBe(0);

    // Team shows her total in amber, with how far short it fell.
    await admin.goto(`/timeclock/team?day=${period.start}`);
    const row = admin.getByRole('row').filter({ hasText: person.name });
    await expect(row).toContainText(`${hours(sheet.shortHours)} h short`);
    await shot(admin, `Team with a short period ${device}`);

    // Exceptions says it too, as something to check.
    await admin.goto(`/timeclock/reports?tab=exceptions&day=${period.start}`);
    await expect(admin.getByRole('main')).toContainText(
      `The period ended ${hours(sheet.shortHours)} h short of the hours expected`,
    );
    const chip = admin.getByRole('button', { name: /^Short of expected/ });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    // Its color fades in; capture once it has.
    await admin.waitForTimeout(300);
    await shot(admin, `Exceptions short of expected ${device}`);

    // Paid only for the hours they work, someone can expect none.
    await admin.goto('/timeclock/people');
    const personRow = admin
      .getByRole('row')
      .filter({ has: admin.getByRole('checkbox', { name: `Select ${person.name}` }) });
    await choose(admin, personRow, 'Edit settings…');
    const edit = admin.getByRole('dialog', { name: `Edit ${person.name}` });
    const field = edit.getByLabel('Expected hours a week');
    await expect(field).toHaveAttribute('placeholder', 'Default: 40');
    await field.fill('0');
    await expect(admin.getByRole('menu')).toHaveCount(0);
    await admin.waitForTimeout(300);
    await shot(admin, `Expected hours in People ${device}`);
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toHaveCount(0);
    const saved = (await api(admin, 'get', '/people')).people.find((p: { id: string }) => p.id === person.id);
    expect(saved).toMatchObject({ expectedWeeklyHours: 0, expectedWeeklyHoursOverride: 0 });
    expect(await api(ada, 'get', `/timesheet?day=${period.start}`)).toMatchObject({ expectedHours: 0, shortHours: 0 });
    await admin.goto(`/timeclock/team?day=${period.start}`);
    await expect(admin.getByRole('row').filter({ hasText: person.name })).not.toContainText('short');
  });
}
