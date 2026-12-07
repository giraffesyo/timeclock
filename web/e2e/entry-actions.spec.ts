import { DateTime } from 'luxon';
import { column, expect, instant, lastWeek, test } from './fixtures';

const menuLabels = ['Edit time', 'Duplicate', 'Split entry…', 'Pin to favorites'];

test('a calendar block opens the same actions by right-click, keyboard, and More', async ({ me }, testInfo) => {
  const { page, api } = me;
  const week = lastWeek();
  await api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '11:00'), 'Review the plan');
  const menu = page.getByRole('menu');
  const block = page.getByRole('button', { name: /^Edit Review the plan/ });
  const more = page.getByRole('button', { name: 'More actions for Review the plan' });

  await page.setViewportSize({ width: 1440, height: 840 });
  await page.goto(`/?day=${week.day(0)}`);
  await expect(more).toBeInViewport();
  await expect(async () => {
    if (!(await menu.isVisible())) await more.click();
    await expect(menu.getByRole('menuitem')).toHaveText(menuLabels, { timeout: 1000 });
  }).toPass();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const path = testInfo.outputPath('calendar-entry-actions-desktop.png');
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach('calendar-entry-actions-desktop', { path, contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await expect(async () => {
    if (!(await menu.isVisible())) await block.click({ button: 'right' });
    await expect(menu.getByRole('menuitem')).toHaveText(menuLabels, { timeout: 1000 });
  }).toPass();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  for (const shortcut of ['Shift+F10', 'ContextMenu']) {
    await block.press(shortcut);
    await expect(menu.getByRole('menuitem')).toHaveText(menuLabels);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }

  await block.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Edit time' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit time' })).toBeVisible();
});

test('on a phone, tap More to split an entry in the calendar or list', async ({ someone }, testInfo) => {
  const { page, api } = await someone('ada', { viewport: { width: 390, height: 844 }, hasTouch: true });
  const week = lastWeek();
  await api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '11:00'), 'Review the plan');
  const more = page.getByRole('button', { name: 'More actions for Review the plan' });
  const menu = page.getByRole('menu');
  const split = page.getByRole('dialog', { name: 'Split entry', exact: true });

  for (const view of ['calendar', 'list']) {
    await page.goto(`/?day=${week.day(0)}&view=${view}`);
    await expect(more).toBeInViewport();
    await expect(async () => {
      if (!(await menu.isVisible())) await more.tap();
      await expect(menu.getByRole('menuitem')).toHaveText(menuLabels, { timeout: 1000 });
    }).toPass();
    const menuPath = testInfo.outputPath(`${view}-entry-actions-mobile.png`);
    await page.screenshot({ path: menuPath, animations: 'disabled' });
    await testInfo.attach(`${view}-entry-actions-mobile`, { path: menuPath, contentType: 'image/png' });
    await menu.getByRole('menuitem', { name: 'Split entry…' }).tap();
    await expect(split).toBeVisible();
    if (view === 'calendar') {
      const splitPath = testInfo.outputPath('calendar-split-dialog-mobile.png');
      await page.screenshot({ path: splitPath, animations: 'disabled' });
      await testInfo.attach('calendar-split-dialog-mobile', { path: splitPath, contentType: 'image/png' });
      await split.getByRole('button', { name: 'Cancel' }).tap();
      await expect(split).toBeHidden();
    } else {
      await split.getByRole('button', { name: 'Split', exact: true }).tap();
      await expect(split).toBeHidden();
      await expect(page.getByRole('listitem').filter({ hasText: 'Review the plan' })).toHaveCount(2);
    }
  }
});

test('calendar Duplicate copies the exact timestamps to the caller and does not pin other people’s time', async ({
  me,
  someone,
  manages,
}) => {
  const boss = await someone('boss');
  await manages(boss, me);
  const week = lastWeek();
  const start = DateTime.fromISO(week.at(1, '09:00')).plus({ seconds: 10 }).toISO() as string;
  const end = DateTime.fromISO(week.at(1, '11:00')).plus({ seconds: 40 }).toISO() as string;
  const original = await me.api.entry('Acme / Platform', start, end, 'Build the report');
  const { page, api } = boss;
  await page.goto(`/?person=${me.id}&day=${week.day(1)}`);
  await page.getByRole('button', { name: /^Edit Build the report/ }).press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText(menuLabels.slice(0, -1));
  const posting = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/entries'));
  await menu.getByRole('menuitem', { name: 'Duplicate' }).click();
  expect((await posting).postDataJSON()).not.toHaveProperty('personId');
  const path = `/entries?from=${week.day(1)}&to=${week.day(1)}`;
  await expect
    .poll(async () => (await api.get(path)).entries)
    .toMatchObject([
      {
        personId: boss.id,
        startedAt: original.startedAt,
        endedAt: original.endedAt,
        note: original.note,
        projectId: original.projectId,
      },
    ]);
  await expect(column(page, 1).locator('[data-entry]')).toHaveCount(1);
});

test('the editor pins the saved pair and can split it without losing the exact endpoints', async ({ me }, testInfo) => {
  const { page, api } = me;
  const week = lastWeek();
  const start = DateTime.fromISO(week.at(0, '09:00')).plus({ seconds: 10 }).toISO() as string;
  const end = DateTime.fromISO(week.at(0, '11:00')).plus({ seconds: 40 }).toISO() as string;
  const original = await api.entry('Acme / Platform', start, end, 'Prepare the export');
  await page.goto(`/?day=${week.day(0)}`);

  const block = page.getByRole('button', { name: /^Edit Prepare the export/ });
  await block.press('Enter');
  const edit = page.getByRole('dialog', { name: 'Edit time' });
  const actions = edit.getByRole('button', { name: 'Entry actions' });
  const note = edit.getByRole('combobox', { name: 'Note' });
  await note.fill('Unsaved note');
  await actions.click();
  const pin = edit.getByRole('menuitem', { name: 'Pin to favorites' });
  await expect(pin).toBeEnabled();
  await pin.click();
  await expect
    .poll(async () => (await api.get('/clock/favorites')).favorites)
    .toMatchObject([{ note: original.note, projectId: original.projectId }]);
  await expect(note).toHaveValue('Unsaved note');
  await edit.getByRole('button', { name: 'Close entry' }).click();

  await block.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Unpin from favorites' }).click();
  await expect.poll(async () => (await api.get('/clock/favorites')).favorites ?? []).toHaveLength(0);

  await block.press('Enter');
  await actions.click();
  await edit.getByRole('menuitem', { name: 'Split entry…' }).click();
  await expect(edit).toBeHidden();
  const split = page.getByRole('dialog', { name: 'Split entry', exact: true });
  await expect(split).toBeVisible();
  const path = testInfo.outputPath('calendar-split-dialog.png');
  await page.screenshot({ path });
  await testInfo.attach('calendar-split-dialog', { path, contentType: 'image/png' });
  await split.getByLabel('Split date').fill(week.day(0));
  await split.getByLabel('Split time').fill('10:00');
  await split.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(split).toBeHidden();
  await expect(column(page, 0).locator('[data-entry]')).toHaveCount(2);
  const { entries } = await api.get(`/entries?from=${week.day(0)}&to=${week.day(0)}`);
  expect(entries).toMatchObject([
    { id: original.id, startedAt: original.startedAt, note: original.note, projectId: original.projectId },
    { endedAt: original.endedAt, note: original.note, projectId: original.projectId },
  ]);
  expect(instant(entries[0].endedAt)).toBe(instant(week.at(0, '10:00')));
  expect(entries[0].endedAt).toBe(entries[1].startedAt);
});

test('locked blocks and empty hours leave the browser context menu alone', async ({ me }) => {
  const { page, api } = me;
  const week = lastWeek();
  await api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '11:00'), 'Approved work');
  await api.post('/timesheet/submit', { day: week.day(0) });
  await page.goto(`/?day=${week.day(0)}`);
  const menu = page.getByRole('menu');
  const locked = page.getByRole('img', { name: /^Approved work.*in a submitted timesheet$/ });
  await expect(page.getByRole('button', { name: 'More actions for Approved work' })).toHaveCount(0);
  await locked.click({ button: 'right' });
  await expect(menu).toHaveCount(0);

  await column(page, 2).click({ button: 'right', position: { x: 16, y: 480 } });
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto(`/?day=${week.day(0)}&view=list`);
  const row = page.getByRole('listitem').filter({ hasText: 'Approved work' });
  await expect(row).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  await row.click({ button: 'right' });
  await expect(menu).toHaveCount(0);
});

test('running entries can be pinned but not split', async ({ me }) => {
  const { page, api } = me;
  const running = await api.clockInAgo('Acme / Platform', 60, 'On the clock');
  await page.goto('/');
  const block = page
    .locator(`[data-entry="${running.id}"]`)
    .last()
    .getByRole('button', { name: /^Edit On the clock/ });
  await block.press('Shift+F10');
  await expect(page.getByRole('menuitem')).toHaveText(['Edit time', 'Pin to favorites']);
});
