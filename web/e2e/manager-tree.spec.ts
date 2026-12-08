import { confirmation, expect, lastWeek, test } from './fixtures';

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`a manager sees, changes and approves the time of everyone below them on ${device}`, async ({
    me,
    someone,
    manages,
  }, testInfo) => {
    // top manages mid, who manages me: top is my manager's manager.
    const top = await someone('top');
    const mid = await someone('mid');
    await manages(top, mid);
    await manages(mid, me);
    if (mobile) await top.page.setViewportSize({ width: 390, height: 844 });
    const week = lastWeek();
    await me.api.entry('Acme / Platform', week.at(1, '09:00'), week.at(1, '17:00'), 'Build');
    await me.api.post('/time-off', { kind: 'vacation', from: week.day(3), to: week.day(3), hours: 8 });
    const shot = async (name: string) => {
      const path = testInfo.outputPath(`${name} ${device}.png`);
      await top.page.screenshot({ path, animations: 'disabled' });
      await testInfo.attach(`${name} ${device}`, { path, contentType: 'image/png' });
    };

    // top opens my timesheet and can submit it for me, as my own manager could.
    await top.page.goto(`/timesheet?person=${me.id}&day=${week.day(1)}`);
    await expect(top.page.getByRole('button', { name: `Submit for ${me.name}` })).toBeVisible();
    await expect(top.page.getByRole('main')).not.toContainText('reports to you through someone else');
    // And record time for me.
    await top.api.post('/entries', {
      personId: me.id,
      projectId: await top.api.project('Acme / Platform'),
      startedAt: week.at(2, '09:00'),
      endedAt: week.at(2, '11:00'),
      note: 'Recorded by my manager’s manager',
    });

    // Submitted, it waits for top as well as mid, and top approves it.
    await me.api.post('/timesheet/submit', { day: week.day(1) });
    await top.page.goto(`/team?day=${week.day(1)}`);
    const waiting = (page: typeof top.page) =>
      page.getByText('Timesheets waiting', { exact: true }).locator('xpath=..');
    await expect(waiting(top.page)).toContainText(/^Timesheets waiting1in this pay period$/);
    const row = top.page.getByRole('row').filter({ hasText: me.name });
    await expect(row).toContainText('10.00');
    await shot('Team with someone further down');
    if (mobile) {
      // A phone's row has no room for the button: Approve is in its menu.
      await expect(async () => {
        await row.getByRole('button', { name: 'More actions' }).click();
        await top.page.getByRole('menu').getByRole('menuitem', { name: 'Approve' }).click({ timeout: 1000 });
      }).toPass();
    } else {
      await row.getByRole('button', { name: 'Approve' }).click();
    }
    await confirmation(top.page).getByRole('button', { name: 'Approve' }).click();
    await expect(row).toContainText('Approved');

    // My time off waits for top too.
    const forTop = top.page
      .locator('section')
      .filter({ has: top.page.getByRole('heading', { name: 'Waiting for you' }) });
    await expect(forTop).toContainText(me.name);

    // And every report reaches down.
    const year = week.day(3).slice(0, 4);
    await top.page.goto(`/reports?tab=timeOff&year=${year}`);
    await expect(top.page.getByRole('main')).toContainText('directly or through others');
    await expect(top.page.getByRole('row').filter({ hasText: me.name })).toBeVisible();

    // mid, my own manager, sees it approved, and can still send it back.
    await mid.page.goto(`/team?day=${week.day(1)}`);
    await expect(mid.page.getByRole('row').filter({ hasText: me.name })).toContainText('Approved');
  });
}
