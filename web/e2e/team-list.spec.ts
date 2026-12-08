import type { Locator, Page } from '@playwright/test';
import { confirmation, expect, lastWeek, test } from './fixtures';

/** The row menu's items. It closes on any scroll, so open it again if bringing the row into view moved the page. */
async function menuItems(page: Page, target: Locator, button?: 'right') {
  const menu = page.getByRole('menu');
  let items: string[] = [];
  await target.scrollIntoViewIfNeeded();
  await expect(async () => {
    await target.click(button ? { button } : {});
    await expect(menu.getByRole('menuitem').first()).toBeVisible({ timeout: 1000 });
    // The menu's own items: a submenu the pointer happens to open lists its items inside.
    items = (await menu.first().getByRole('menuitem').allTextContents()).map((s) => s.trim());
    // Read while one menu replaces another, it can come back empty: read again.
    expect(items.length).toBeGreaterThan(0);
  }).toPass();
  return items;
}

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`the team list opens timesheets, decides from its menu, and sorts and filters on ${device}`, async ({
    me,
    someone,
    manages,
  }, testInfo) => {
    const boss = await someone('boss');
    const other = await someone('ben');
    await manages(boss, me, other);
    const week = lastWeek();
    await me.api.entry('Acme / Platform', week.at(1, '09:00'), week.at(1, '17:00'));
    await me.api.post('/timesheet/submit', { day: week.day(1) });
    await other.api.entry('Acme / Platform', week.at(2, '09:00'), week.at(2, '13:00'));

    const page = boss.page;
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/team?day=${week.day(1)}`);
    const row = (p: { name: string }) => page.getByRole('row').filter({ hasText: p.name });
    // A cell away from the name, whose profile card would cover the menus.
    const away = (p: { name: string }) => row(p).getByRole('cell').filter({ hasNotText: p.name }).first();
    await expect(row(me)).toContainText('Waiting for approval');
    await expect(row(other)).toContainText('Not submitted');
    if (mobile) {
      // On a phone the status sits under the name, and nothing runs off the side.
      const table = page.getByRole('table');
      expect(
        await table.evaluate((t) => (t.parentElement?.scrollWidth ?? 0) - (t.parentElement?.clientWidth ?? 0)),
      ).toBe(0);
      const chip = row(me).getByText('Waiting for approval', { exact: true }).filter({ visible: true });
      await expect(chip).toBeInViewport({ ratio: 1 });
      const nameBox = await row(me).getByRole('button', { name: me.name, exact: true }).boundingBox();
      const chipBox = await chip.boundingBox();
      expect((chipBox?.y ?? 0) > (nameBox?.y ?? 0)).toBe(true);
    }

    // Names are the same profiles as on People: a card with the email on hover.
    const name = row(other).getByRole('button', { name: other.name, exact: true });
    await name.hover();
    await expect(page.getByText(other.email).first()).toBeVisible();
    await page.screenshot({ path: `/tmp/timeclock-team-profiles-card-${device}.png` });
    await testInfo.attach(`Team profile card ${device}`, {
      path: `/tmp/timeclock-team-profiles-card-${device}.png`,
      contentType: 'image/png',
    });
    await page.mouse.move(0, 0);
    await expect(page.getByText(other.email)).toHaveCount(0);

    // Sorted by name, and the Display menu turns the order around.
    const names = async () => {
      const text = await page.getByRole('table').locator('tbody tr').allTextContents();
      return [me, other].map((p) => text.findIndex((t) => t.includes(p.name)));
    };
    const before = async () => {
      const [a, b] = await names();
      return a < b;
    };
    expect(await before()).toBe(true);
    await page.getByRole('button', { name: 'Display options' }).click();
    await page.getByRole('dialog', { name: 'Display options' }).getByRole('button', { name: 'Ascending' }).click();
    await page.keyboard.press('Escape');
    await expect.poll(before).toBe(false);

    // A waiting timesheet's menu decides it, from ⋯ or a right click alike; the other only opens.
    const fromButton = await menuItems(page, row(me).getByRole('button', { name: 'More actions' }));
    expect(fromButton).toEqual(['Open timesheet', 'Open timer', 'Approve', 'Send back', 'Copy']);
    await page.keyboard.press('Escape');
    expect(await menuItems(page, away(me), 'right')).toEqual(fromButton);
    await page.screenshot({ path: `/tmp/timeclock-team-menu-${device}.png` });
    await testInfo.attach(`Team menu ${device}`, {
      path: `/tmp/timeclock-team-menu-${device}.png`,
      contentType: 'image/png',
    });
    await page.keyboard.press('Escape');
    expect(await menuItems(page, away(other), 'right')).toEqual(['Open timesheet', 'Open timer', 'Copy']);
    await page.keyboard.press('Escape');

    // The keyboard's menu key opens it too.
    await expect(async () => {
      await row(me).getByRole('button', { name: me.name, exact: true }).focus();
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menu')).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.keyboard.press('Escape');
    await row(me).getByRole('button', { name: me.name, exact: true }).blur();

    // Approve is pinned on the row (from 44rem up) and in the menu, and still asks first.
    if (!mobile) {
      await row(me).hover();
      await expect(row(me).getByRole('button', { name: 'Approve' })).toBeVisible();
      await page.screenshot({ path: `/tmp/timeclock-team-pinned-${device}.png` });
      await testInfo.attach(`Team pinned ${device}`, {
        path: `/tmp/timeclock-team-pinned-${device}.png`,
        contentType: 'image/png',
      });
      await row(me).getByRole('button', { name: 'Approve' }).click();
    } else {
      await expect(async () => {
        await away(me).click({ button: 'right' });
        await page.getByRole('menu').getByRole('menuitem', { name: 'Approve' }).click({ timeout: 1000 });
      }).toPass();
    }
    await confirmation(page).getByRole('button', { name: 'Approve' }).click();
    await expect(row(me)).toContainText('Approved');
    expect(await menuItems(page, away(me), 'right')).toEqual(['Open timesheet', 'Open timer', 'Copy']);
    await page.keyboard.press('Escape');
    // The row's menu fades out, still in the page: gone first, the filter's Timesheet isn't mistaken for its Open timesheet.
    await expect(page.getByRole('menu')).toHaveCount(0);

    // The status filter. Away from the names first: a focused or hovered name keeps its profile card open.
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.getByRole('button', { name: 'Filter' }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Timesheet' }).click();
    await page.getByRole('menu').getByRole('menuitemcheckbox', { name: 'Not submitted', exact: true }).click();
    // A checkbox row leaves its menu open, and Escape closes a submenu first.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(row(other)).toBeVisible();
    await expect(row(me)).toHaveCount(0);
    await page.screenshot({ path: `/tmp/timeclock-team-filter-${device}.png` });
    await testInfo.attach(`Team filter ${device}`, {
      path: `/tmp/timeclock-team-filter-${device}.png`,
      contentType: 'image/png',
    });

    // A click on the row opens the person's timesheet: anywhere but its controls, like the status badge.
    await row(other)
      .getByRole('cell')
      .filter({ hasNot: page.getByRole('button') })
      .filter({ visible: true })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/timesheet\\?.*person=${other.id}`));
  });
}

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test(`who is clocked in now reads the same in every pay period on ${device}`, async ({
    me,
    someone,
    manages,
  }, testInfo) => {
    const boss = await someone('boss');
    const other = await someone('ben');
    await manages(boss, me, other);
    // Clocked in this morning, in the current period only.
    await me.api.clockInAgo('Acme / Platform', 30);

    const page = boss.page;
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const row = (p: { name: string }) => page.getByRole('row').filter({ hasText: p.name });
    await page.goto('/team');
    await expect(row(me)).toContainText('Clocked in');
    await expect(row(other)).not.toContainText('Clocked in');

    // Two periods back, before the clock started, it still says who is on now.
    for (let back = 0; back < 2; back++) {
      const shown = page.url();
      await page.getByRole('button', { name: 'Previous pay period' }).click();
      await expect(page).not.toHaveURL(shown);
    }
    await expect(row(me)).toContainText('Clocked in');
    await expect(row(other)).not.toContainText('Clocked in');
    await page.screenshot({ path: `/tmp/timeclock-team-clocked-in-past-${device}.png` });
    await testInfo.attach(`Team clocked in, earlier period ${device}`, {
      path: `/tmp/timeclock-team-clocked-in-past-${device}.png`,
      contentType: 'image/png',
    });
  });
}
