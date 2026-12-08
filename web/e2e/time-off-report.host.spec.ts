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
      await admin.screenshot({ path, animations: 'disabled' });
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
    // And time on a project: four hours for Ada, two for Bob.
    const platform = await api(admin, 'post', '/projects', { name: 'Platform', billable: false });
    const at = (n: number, hour: number) => monday.plus({ days: n }).set({ hour }).toUTC().toISO();
    await api(ada, 'post', '/entries', {
      projectId: platform.id,
      startedAt: at(4, 9),
      endedAt: at(4, 13),
      note: 'Build',
    });
    await api(bob, 'post', '/entries', {
      projectId: platform.id,
      startedAt: at(4, 9),
      endedAt: at(4, 11),
      note: 'Handover',
    });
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
    const row = (name: string) => table.getByRole('row').filter({ hasText: name });

    // Bob has left, so he and his types' columns are hidden until asked for.
    await expect(admin.getByRole('main')).toContainText('1 former employee');
    await expect(table.getByRole('columnheader')).toHaveText([
      'Person',
      'Vacation',
      'Total taken',
      'Booked ahead',
      'Pending',
    ]);
    await expect(row(adaPerson.name).getByRole('cell')).toHaveText(['16.00', '16.00', '0.00', '0.00']);
    await expect(row(bobPerson.name)).toHaveCount(0);
    await expect(table.locator('tfoot').getByRole('cell')).toHaveText(['16.00', '16.00', '0.00', '0.00']);
    const exportLink = admin.getByRole('link', { name: 'Export CSV' });
    await expect(exportLink).toHaveAttribute('href', /former=false/);
    await shot(`Time off report ${device}`);

    // Shown, Bob is dimmed and marked inactive.
    const showFormer = admin.getByRole('switch', { name: 'Show former employees' });
    await expect(showFormer).not.toBeChecked();
    // Its words turn it on too.
    await admin.getByText('1 former employee', { exact: true }).click();
    await expect(admin).toHaveURL(/former=true/);
    await expect(showFormer).toBeChecked();
    await expect(table.getByRole('columnheader')).toHaveText([
      'Person',
      'Vacation',
      'Sick',
      'Extended leave',
      'Total taken',
      'Booked ahead',
      'Pending',
    ]);
    await expect(row(adaPerson.name).getByRole('cell')).toHaveText(['16.00', '0.00', '0.00', '16.00', '0.00', '0.00']);
    await expect(row(bobPerson.name).getByRole('cell')).toHaveText(['0.00', '4.00', '8.00', '12.00', '0.00', '0.00']);
    await expect(row(bobPerson.name)).toContainText('Inactive');
    await expect(row(bobPerson.name)).toHaveClass(/opacity-60/);
    await expect(row(adaPerson.name)).not.toHaveClass(/opacity-60/);
    await expect(table.locator('tfoot').getByRole('cell')).toHaveText([
      '16.00',
      '4.00',
      '8.00',
      '28.00',
      '0.00',
      '0.00',
    ]);
    await expect(exportLink).not.toHaveAttribute('href', /former=/);
    await shot(`Time off report with former employees ${device}`);

    // The export is a row per person and a column per type, with or without former employees.
    const csv = async (query: string) =>
      (
        await (
          await admin.request.get(`/timeclock/api/v1/reports/time-off.csv?from=${year}-01-01&to=${year}-12-31${query}`)
        ).text()
      )
        .trim()
        .split('\n');
    expect(await csv('')).toEqual([
      'person,Vacation,Sick,Extended leave,booked ahead,pending',
      `${adaPerson.name},16.00,0.00,0.00,0.00,0.00`,
      `${bobPerson.name},0.00,4.00,8.00,0.00,0.00`,
    ]);
    expect(await csv('&former=false')).toEqual([
      'person,Vacation,booked ahead,pending',
      `${adaPerson.name},16.00,0.00,0.00`,
    ]);

    // The project report hides Bob too, until asked: his hours go with him from every total.
    const range = `from=${day(0)}&to=${day(6)}`;
    await admin.goto(`/timeclock/reports?tab=projects&${range}`);
    const projects = admin.getByRole('table');
    const personRow = (name: string) => projects.getByRole('row').filter({ hasText: name });
    await expect(personRow(adaPerson.name)).toContainText('4.00');
    await expect(personRow(bobPerson.name)).toHaveCount(0);
    await expect(projects.locator('tfoot')).toContainText('4.00');
    await expect(admin.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', /former=false/);
    const showInProjects = admin.getByRole('switch', { name: 'Show former employees' });
    await expect(showInProjects).not.toBeChecked();
    await admin.getByText('1 former employee', { exact: true }).click();
    await expect(showInProjects).toBeChecked();
    await expect(personRow(bobPerson.name)).toContainText('2.00');
    await expect(personRow(bobPerson.name)).toContainText('Inactive');
    await expect(personRow(bobPerson.name)).toHaveClass(/opacity-60/);
    await expect(projects.locator('tfoot')).toContainText('6.00');
    await shot(`Project report with former employees ${device}`);
    // Shown in one report, they're shown in the next.
    await admin.getByRole('navigation', { name: 'Reports' }).getByRole('link', { name: 'Time off' }).click();
    await admin.getByRole('button', { name: 'Previous year' }).click();
    await expect(admin.getByRole('switch', { name: 'Show former employees' })).toBeChecked();
    const projectsCsv = async (query: string) =>
      (await (await admin.request.get(`/timeclock/api/v1/reports/projects.csv?${range}${query}`)).text())
        .trim()
        .split('\n');
    expect(await projectsCsv('')).toEqual([
      'customer,project,code,billable,person,hours',
      `,Platform,,false,${adaPerson.name},4.00`,
      `,Platform,,false,${bobPerson.name},2.00`,
    ]);
    expect(await projectsCsv('&former=false')).toEqual([
      'customer,project,code,billable,person,hours',
      `,Platform,,false,${adaPerson.name},4.00`,
    ]);

    // Someone who isn't a manager sees only their own, through the API; the tab isn't theirs.
    const own = await api(ada, 'get', `/reports/time-off?from=${year}-01-01&to=${year}-12-31`);
    expect(own.rows.map((r: { personId: string }) => r.personId)).toEqual([adaPerson.id]);
  });
}
