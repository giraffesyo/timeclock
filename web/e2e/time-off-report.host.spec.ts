import { type Browser, expect, type Page, test } from '@playwright/test';
import { DateTime } from 'luxon';
import { workspaceKey } from './accounts';

// Time off types are the workspace's, so this runs in a host organization of its own.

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

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`the time off report shows each person's year by type, and exports it, on ${device}`, async ({
    browser,
  }, testInfo) => {
    const org = workspaceKey('time-off-report');
    const admin = await as(browser, 'admin@host.test', org);
    const ada = await as(browser, 'ada@host.test', org);
    const bob = await as(browser, 'bob@host.test', org);
    if (mobile) await admin.setViewportSize({ width: 390, height: 844 });
    const shot = async (name: string) => {
      const path = testInfo.outputPath(`${name}.png`);
      await admin.screenshot({ path });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    };

    // Last year: two days of vacation for Ada, a half day sick and a day of extended leave for Bob.
    const { settings, person: adaPerson } = await api(ada, 'get', '/me');
    const { person: bobPerson } = await api(bob, 'get', '/me');
    const year = DateTime.now().setZone(settings.timezone).year - 1;
    const monday = DateTime.fromObject({ year, month: 3, day: 1 }, { zone: settings.timezone }).startOf('week');
    const day = (n: number) => monday.plus({ days: n }).toISODate() as string;
    const leave = await api(admin, 'post', '/time-off-types', { name: 'Extended leave', paysAs: 'separate' });
    const recorded = [
      ...(await api(ada, 'post', '/time-off', { kind: 'vacation', from: day(0), to: day(1), hours: 8 })).timeOff,
      ...(await api(bob, 'post', '/time-off', { kind: 'sick', from: day(2), to: day(2), hours: 4 })).timeOff,
      ...(await api(bob, 'post', '/time-off', { typeId: leave.id, from: day(3), to: day(3), hours: 8 })).timeOff,
    ];
    for (const t of recorded) {
      if (t.status === 'pending') await api(admin, 'post', `/time-off/${t.id}/decision`, { approve: true });
    }
    // Bob has since left.
    const bobNow = (await api(admin, 'get', '/people')).people.find((p: { id: string }) => p.id === bobPerson.id);
    await api(admin, 'put', `/people/${bobPerson.id}`, {
      timezone: bobNow.timezone,
      managerId: bobNow.managerOverrideId,
      overtimeExempt: bobNow.overtimeExempt,
      payrollId: bobNow.payrollId,
      active: false,
    });

    // This year has none; the previous year has theirs, by type.
    await admin.goto('/timeclock/reports?tab=timeOff');
    await expect(admin.getByRole('main')).toContainText(`No time off was recorded in ${year + 1}.`);
    await admin.getByRole('button', { name: 'Previous year' }).click();
    const table = admin.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText([
      'Person',
      'Vacation',
      'Sick',
      'Extended leave',
      'Total taken',
      'Booked ahead',
      'Pending',
    ]);
    const row = (name: string) => table.getByRole('row').filter({ hasText: name });
    await expect(row(adaPerson.name).getByRole('cell')).toHaveText(['16.00', '0.00', '0.00', '16.00', '0.00', '0.00']);
    await expect(row(bobPerson.name).getByRole('cell')).toHaveText(['0.00', '4.00', '8.00', '12.00', '0.00', '0.00']);
    await expect(row(bobPerson.name)).toContainText('Inactive');
    await expect(table.locator('tfoot').getByRole('cell')).toHaveText([
      '16.00',
      '4.00',
      '8.00',
      '28.00',
      '0.00',
      '0.00',
    ]);
    await shot(`Time off report ${device}`);

    // The export is a row per person and a column per type.
    const csv = await (
      await admin.request.get(`/timeclock/api/v1/reports/time-off.csv?from=${year}-01-01&to=${year}-12-31`)
    ).text();
    expect(csv.trim().split('\n')).toEqual([
      'person,Vacation,Sick,Extended leave,booked ahead,pending',
      `${adaPerson.name},16.00,0.00,0.00,0.00,0.00`,
      `${bobPerson.name},0.00,4.00,8.00,0.00,0.00`,
    ]);

    // Someone who isn't a manager sees only their own, through the API; the tab isn't theirs.
    const own = await api(ada, 'get', `/reports/time-off?from=${year}-01-01&to=${year}-12-31`);
    expect(own.rows.map((r: { personId: string }) => r.personId)).toEqual([adaPerson.id]);
  });
}
