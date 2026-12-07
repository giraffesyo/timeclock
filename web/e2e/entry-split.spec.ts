import type { Locator, Page } from '@playwright/test';
import { expect, instant, lastWeek, type Person, test } from './fixtures';

async function openSplit(page: Page, note: string) {
  await page
    .getByRole('button', { name: `More actions for ${note}`, exact: true })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Split entry…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Split entry', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('an overnight split rejects outside times and keeps the exact subsecond midpoint', async ({ me }) => {
  const { page, api } = me;
  const week = lastWeek();
  const start = week.at(0, '23:59').replace(':00.000Z', ':59.999999Z');
  const end = week.at(1, '00:00').replace(':00.000Z', ':01.000004Z');
  const note = 'Midnight maintenance';
  const original = await api.entry('Acme / Platform', start, end, note);
  const path = `/entries?from=${week.day(0)}&to=${week.day(1)}`;
  await page.goto(`/?day=${week.day(0)}&view=list`);

  let dialog = await openSplit(page, note);
  await dialog.getByLabel('Split date').fill(week.day(2));
  await dialog.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Choose a date and time after the start and before the end of the entry.',
  );
  expect((await api.get(path)).entries).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  dialog = await openSplit(page, note);
  await expect(dialog.getByLabel('Split date')).toHaveValue(week.day(1));
  await expect(dialog.getByLabel('Split time')).toHaveValue(/^00:00:00\.50{0,2}$/);
  const posting = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith(`/entries/${original.id}/split`),
  );
  await dialog.getByRole('button', { name: 'Split', exact: true }).click();
  const midpoint = week.at(1, '00:00').replace('.000Z', '.500001Z');
  expect((await posting).postDataJSON()).toEqual({ splitAt: midpoint });
  await expect(dialog).toBeHidden();
  const { entries } = await api.get(path);
  expect(entries).toMatchObject([
    { id: original.id, startedAt: original.startedAt, endedAt: expect.stringContaining('.500001') },
    { endedAt: original.endedAt },
  ]);
  expect(instant(entries[0].endedAt)).toBe(instant(midpoint));
  expect(entries[0].endedAt).toBe(entries[1].startedAt);
});

test('a split in the repeated fall-back hour lets the user choose the earlier instant', async ({ me }) => {
  const { page, api } = me;
  const day = '2025-11-02';
  const note = 'Fall-back shift';
  await api.entry('Acme / Platform', `${day}T05:30:00Z`, `${day}T08:30:00Z`, note);
  await page.goto(`/?day=${day}&view=list`);

  const dialog = await openSplit(page, note);
  await expect(dialog.getByLabel('Split time')).toHaveValue('01:00');
  const offset = dialog.getByLabel('Time offset');
  await expect(offset).toHaveValue('-360');
  await offset.selectOption({ label: 'UTC-05:00' });
  await dialog.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(dialog).toBeHidden();
  const { entries } = await api.get(`/entries?from=${day}&to=${day}`);
  expect(entries).toHaveLength(2);
  expect(instant(entries[0].endedAt)).toBe(instant(`${day}T06:00:00Z`));
  expect(entries[0].endedAt).toBe(entries[1].startedAt);
});

async function openPreview({ page, api }: Person) {
  const week = lastWeek();
  const day = week.day(0);
  const note = 'Prepare the project plan';
  const original = await api.entry('Acme / Platform', week.at(0, '09:00'), week.at(0, '11:00'), note);
  await page.goto(`/?day=${day}&view=list`);

  const dialog = await openSplit(page, note);
  const slider = dialog.getByRole('slider', { name: 'Split position', exact: true });
  const time = dialog.getByLabel('Split time');
  await expect(slider).toHaveAttribute('aria-orientation', 'vertical');
  await expect(time).toHaveValue('10:00');
  await expectDurations(dialog, 60);

  async function saveAt(value: string, action: 'click' | 'tap' = 'click') {
    const posting = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith(`/entries/${original.id}/split`),
    );
    await dialog.getByRole('button', { name: 'Split', exact: true })[action]();
    const exact = week.at(0, value);
    const { splitAt } = (await posting).postDataJSON();
    expect(instant(splitAt)).toBe(instant(exact));
    await expect(dialog).toBeHidden();
    const { entries } = await api.get(`/entries?from=${day}&to=${day}`);
    expect(entries).toMatchObject([{ id: original.id, startedAt: original.startedAt }, { endedAt: original.endedAt }]);
    expect(instant(entries[0].endedAt)).toBe(instant(exact));
    expect(entries[1].startedAt).toBe(entries[0].endedAt);
  }

  return { dialog, slider, time, saveAt };
}

async function expectDurations(dialog: Locator, before: number) {
  const format = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:00`;
  const durations = dialog.getByText(/^\d+:\d{2}:\d{2}$/);
  await expect(durations).toHaveText([format(before), format(120 - before)]);
  await expect(durations.first()).toBeVisible();
  await expect(durations.last()).toBeVisible();
}

test('the split slider moves one minute per arrow press and follows the exact time field', async ({ me }) => {
  const { dialog, slider, time, saveAt } = await openPreview(me);
  for (const [key, value] of [
    ['ArrowUp', '09:59'],
    ['ArrowLeft', '09:58'],
    ['ArrowDown', '09:59'],
    ['ArrowRight', '10:00'],
  ]) {
    await slider.press(key);
    await expect(time).toHaveValue(value);
  }
  await expectDurations(dialog, 60);

  await time.fill('10:15');
  await expectDurations(dialog, 75);
  await slider.press('ArrowRight');
  await expect(time).toHaveValue('10:16');
  await expectDurations(dialog, 76);
  await saveAt('10:16');
});

test('dragging the split grip with a mouse updates both parts before saving', async ({ me }, testInfo) => {
  const { page } = me;
  const { dialog, slider, time, saveAt } = await openPreview(me);
  const grip = await slider.boundingBox();
  if (!grip) throw new Error('no split grip');
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(time).toHaveValue('10:00');
  await expectDurations(dialog, 60);

  await page.mouse.move(x, y + 24, { steps: 6 });
  await expect(time).toHaveValue(/^10:(?!00)[0-5]\d$/);
  const value = await time.inputValue();
  await expectDurations(dialog, 60 + Number(value.slice(3)));
  await expect.poll(async () => (await slider.boundingBox())?.y).toBeGreaterThan(grip.y);
  await page.mouse.up();

  const path = testInfo.outputPath('split-preview-desktop.png');
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach('split-preview-desktop', { path, contentType: 'image/png' });
  await saveAt(value);
});

test('dragging the split grip by touch updates both parts before saving', async ({ someone }, testInfo) => {
  const person = await someone('ada', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const { page } = person;
  const { dialog, slider, time, saveAt } = await openPreview(person);
  await slider.scrollIntoViewIfNeeded();
  const grip = await slider.boundingBox();
  if (!grip) throw new Error('no split grip');
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await expect(time).toHaveValue('10:00');
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 4 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await expect(time).toHaveValue(/^09:(?!00)[0-5]\d$/);
  const value = await time.inputValue();
  await expectDurations(dialog, Number(value.slice(3)));

  const path = testInfo.outputPath('split-preview-mobile.png');
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach('split-preview-mobile', { path, contentType: 'image/png' });
  await saveAt(value, 'tap');
});
