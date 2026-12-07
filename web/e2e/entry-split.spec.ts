import type { Page } from '@playwright/test';
import { expect, instant, lastWeek, test } from './fixtures';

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
