import { confirmation, expect, lastWeek, test } from './fixtures';

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`a manager sees everyone below them, and only each person's own manager decides, on ${device}`, async ({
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
      await top.page.screenshot({ path });
      await testInfo.attach(`${name} ${device}`, { path, contentType: 'image/png' });
    };

    // top sees my timesheet, but it's mine and my manager's to change and submit.
    await top.page.goto(`/timesheet?person=${me.id}&day=${week.day(1)}`);
    await expect(top.page.getByRole('main')).toContainText(
      `${me.name} reports to you through someone else. You can see this time`,
    );
    await expect(top.page.getByRole('button', { name: /^Submit/ })).toHaveCount(0);
    await shot('Timesheet of someone further down');
    const end = week.at(2, '17:00');
    const refused = await top.api.try('post', '/entries', {
      personId: me.id,
      startedAt: week.at(2, '09:00'),
      endedAt: end,
    });
    expect(refused.status()).toBe(403);

    // Submitted, it's on top's Team, but mid decides it.
    await me.api.post('/timesheet/submit', { day: week.day(1) });
    await top.page.goto(`/team?day=${week.day(1)}`);
    const row = top.page.getByRole('row').filter({ hasText: me.name });
    await expect(row).toContainText('Their manager decides it.');
    await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(top.page.getByRole('row').filter({ hasText: mid.name })).toBeVisible();
    // It doesn't wait for top, so top's count of waiting timesheets doesn't include it.
    const waiting = (page: typeof top.page) =>
      page.getByText('Timesheets waiting', { exact: true }).locator('xpath=..');
    await expect(waiting(top.page)).toContainText(/^Timesheets waiting0in this pay period$/);
    await shot('Team with someone further down');
    const sheet = await me.api.get(`/timesheet?day=${week.day(1)}`);
    const denied = await top.api.try('post', `/timesheets/${sheet.timesheet.id}/decision`, { approve: true });
    expect(denied.status()).toBe(403);

    // Every report reaches down: my time off is in top's Time off report.
    const year = week.day(3).slice(0, 4);
    await top.page.goto(`/reports?tab=timeOff&year=${year}`);
    await expect(top.page.getByRole('main')).toContainText('directly or through others');
    await expect(top.page.getByRole('row').filter({ hasText: me.name })).toBeVisible();

    // mid, my own manager, approves it.
    await mid.page.goto(`/team?day=${week.day(1)}`);
    await expect(waiting(mid.page)).toContainText(/^Timesheets waiting1in this pay period$/);
    const midRow = mid.page.getByRole('row').filter({ hasText: me.name });
    await midRow.getByRole('button', { name: 'Approve' }).click();
    await confirmation(mid.page).getByRole('button', { name: 'Approve' }).click();
    await expect(midRow).toContainText('Approved');
  });
}
