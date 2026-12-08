import { confirmation, expect, test } from './fixtures';

for (const mobile of [false, true]) {
  test(`an admin connects Toggl once and disconnects it${mobile ? ' on mobile' : ''}`, async ({ adminPerson, me }) => {
    const { page } = await adminPerson();
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    let connected = false;
    let setup: unknown;
    const people = [{ personId: me.id, userId: 123 }];
    await page.route('**/api/v1/integrations/toggl**', async (route) => {
      const req = route.request();
      if (req.url().endsWith('/preview')) {
        await route.fulfill({
          json: {
            workspaces: [{ id: 42, name: 'Trial company', organization_id: 9, admin: true, role: 'admin' }],
            users: req.postDataJSON().workspaceId
              ? [{ user_id: 123, name: 'Trial teammate', email: me.email, inactive: false }]
              : [],
            suggested: req.postDataJSON().workspaceId ? people : [],
          },
        });
        return;
      }
      if (req.method() === 'DELETE') {
        connected = false;
        await route.fulfill({ status: 204 });
        return;
      }
      if (req.method() === 'PUT') {
        setup = req.postDataJSON();
        connected = true;
      }
      await route.fulfill({
        json: {
          available: true,
          connected,
          workspaceId: connected ? 42 : 0,
          from: connected ? '2026-10-01' : '',
          lastSync: null,
          nextSync: null,
          error: '',
          people: connected ? people : [],
          issues: [],
        },
      });
    });
    await page.goto('/settings');
    // An admin reaches it from the sidebar's Manage group, not from Settings.
    await expect(
      page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('link', { name: 'Integrations' }),
    ).toHaveCount(0);
    const integrations = page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Integrations' });
    await integrations.click();
    await expect(page).toHaveURL(/\/integrations$/);
    await expect(integrations).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Integrations', exact: true })).toBeVisible();
    await expect(page.getByText(/^Use Timeclock alongside Toggl\./)).toBeVisible();
    await page.getByLabel('Toggl API token').fill('mock-token');
    await page.getByRole('button', { name: 'Find workspaces and people' }).click();
    await page.getByRole('combobox', { name: 'Toggl workspace' }).selectOption('42');
    await expect(page.getByRole('button', { name: 'Trial teammate' })).toContainText(me.name);
    await page.getByRole('button', { name: 'Connect and start syncing' }).click();
    await expect(page.getByRole('button', { name: 'Manage connection' })).toBeVisible();
    expect(setup).toMatchObject({ token: 'mock-token', workspaceId: 42, from: '', people });
    expect(await page.locator('body').evaluate((body) => body.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/timeclock-integrations-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    const dialog = confirmation(page);
    await expect(dialog).toContainText('all person, project and entry mappings');
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(page.getByLabel('Toggl API token')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Manage connection' })).toHaveCount(0);
  });
}

test('a non-admin cannot manage integrations', async ({ me }) => {
  await me.page.goto('/integrations');
  await expect(
    me.page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Integrations' }),
  ).toHaveCount(0);
  await expect(me.page.getByText('An admin manages payroll settings, projects and people.')).toBeVisible();
  await expect(me.page.getByLabel('Toggl API token')).toHaveCount(0);
  const response = await me.api.try('post', '/integrations/toggl/preview', { token: 'secret', workspaceId: 0 });
  expect(response.status()).toBe(403);
});

// Both connect the one workspace to Toggl, so they take turns.
test.describe('through the real backend', () => {
  test.describe.configure({ mode: 'serial' });

  // The browser, API, PostgreSQL, and Hopper worker are real. Only Toggl's
  // external HTTP API is replaced by e2e/toggl.mjs; no real token is read.
  test('full history, two-way edits, disconnect, and reconnect through the real backend', async ({
    adminPerson,
    me,
    request,
  }) => {
    test.setTimeout(180_000);
    const { page, api } = await adminPerson();
    const { SERVICES_URL } = await import('../playwright.config');
    const seeded = await request.post(`${SERVICES_URL}/toggl-test`, { data: { email: me.email } });
    const sandbox = await seeded.json();
    const remote = async () => (await request.get(`${SERVICES_URL}/toggl-test/${sandbox.id}`)).json();
    const historical = async () => (await me.api.get('/entries?from=2014-01-01&to=2019-12-31')).entries;
    const connect = async () => {
      await page.getByLabel('Toggl API token').fill(sandbox.token);
      await page.getByRole('button', { name: 'Find workspaces and people' }).click();
      await page.getByRole('combobox', { name: 'Toggl workspace' }).selectOption(String(sandbox.id));
      await expect(page.getByRole('button', { name: 'Toggl teammate' })).toContainText(me.name);
      await expect(page.getByRole('combobox', { name: 'Time entry history' })).toHaveValue('all');
      await page.getByRole('button', { name: 'Connect and start syncing' }).click();
      await expect(page.getByRole('button', { name: 'Manage connection' })).toBeVisible();
    };
    const sweep = async () => {
      await expect
        .poll(
          async () => {
            const status = await api.get('/integrations/toggl');
            expect(status.error).toBe('');
            if (!status.historyComplete) await api.post('/integrations/toggl/sync');
            return status.historyComplete;
          },
          { timeout: 60_000, intervals: [500, 1000] },
        )
        .toBe(true);
    };
    const disconnect = async () => {
      await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
      const dialog = confirmation(page);
      await expect(dialog).toContainText('all person, project and entry mappings');
      await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(page.getByLabel('Toggl API token')).toHaveValue('');
    };

    await page.goto('/integrations');
    await connect();
    await sweep();
    const imported = await historical();
    expect(imported).toHaveLength(3);
    expect(imported.map((e: { note: string }) => e.note)).toEqual([
      'Historical planning',
      'Historical delivery',
      'Later historical work',
    ]);
    const { projects } = await me.api.get('/projects?archived=true');
    expect(projects.some((p: { name: string }) => p.name === `Archived project ${sandbox.id}`)).toBe(true);
    expect(
      (await remote()).requests.some((r: { body?: { first_row_number?: number } }) => r.body?.first_row_number === 1),
    ).toBe(true);
    await page.reload();
    await expect(page.getByText('Historical scan complete.', { exact: false })).toBeVisible();

    const original = imported[0];
    await me.api.put(`/entries/${original.id}`, {
      startedAt: original.startedAt,
      endedAt: original.endedAt,
      projectId: original.projectId,
      note: 'Edited in Timeclock',
    });
    await api.post('/integrations/toggl/sync');
    await expect
      .poll(async () => (await remote()).entries.find((e: { id: number }) => e.id === 1)?.description)
      .toBe('Edited in Timeclock');

    // Cancel is harmless; confirm removes the connection but keeps recorded data.
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await confirmation(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation(page)).toHaveCount(0);
    expect((await api.get('/integrations/toggl')).connected).toBe(true);
    await disconnect();
    const disconnected = await api.get('/integrations/toggl');
    expect(disconnected).toMatchObject({
      connected: false,
      workspaceId: 0,
      people: [],
      issues: [],
      historyComplete: false,
      historyThrough: '',
    });
    expect((await historical()).map((e: { id: string }) => e.id)).toEqual(imported.map((e: { id: string }) => e.id));
    const calls = (await remote()).requests.length;
    await api.post('/integrations/toggl/sync');
    await page.waitForTimeout(1500); // Allow a worker tick to prove the disconnected job is idle.
    expect((await remote()).requests).toHaveLength(calls);
    const withoutToken = await api.try('post', '/integrations/toggl/preview', { token: '', workspaceId: sandbox.id });
    expect(withoutToken.ok()).toBe(false);

    // Both apps change the same old entry while disconnected. Reconnect must
    // recover its identity, preserve both versions, and offer a conflict.
    await me.api.put(`/entries/${original.id}`, {
      startedAt: original.startedAt,
      endedAt: original.endedAt,
      projectId: original.projectId,
      note: 'Local offline edit',
    });
    await request.put(`${SERVICES_URL}/toggl-test/${sandbox.id}/entries/1`, {
      data: { description: 'Remote offline edit' },
    });
    await connect();
    await sweep();
    const reconnected = await historical();
    expect(reconnected.map((e: { id: string }) => e.id)).toEqual(imported.map((e: { id: string }) => e.id));
    expect((await remote()).entries).toHaveLength(4);
    await page.reload();
    await expect(page.getByText('Local offline edit ·', { exact: false })).toBeVisible();
    await expect(page.getByText('Remote offline edit ·', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Keep Toggl version' }).click();
    await confirmation(page).getByRole('button', { name: 'Confirm choice' }).click();
    await api.post('/integrations/toggl/sync');
    await expect
      .poll(async () => (await historical()).find((e: { id: string }) => e.id === original.id)?.note)
      .toBe('Remote offline edit');
    expect((await api.get('/integrations/toggl')).issues).toEqual([]);
    await disconnect();
  });

  test('a former employee added from Toggl has their history imported, and nothing is sent back', async ({
    adminPerson,
    me,
    request,
  }, testInfo) => {
    test.setTimeout(180_000);
    const { page, api } = await adminPerson();
    const { SERVICES_URL } = await import('../playwright.config');
    const formerEmail = `former-${Date.now().toString(36)}${process.pid}@e2e.test`;
    const seeded = await request.post(`${SERVICES_URL}/toggl-test`, {
      data: { email: me.email, former: { email: formerEmail, name: 'Former Teammate' } },
    });
    const sandbox = await seeded.json();
    const remote = async () => (await request.get(`${SERVICES_URL}/toggl-test/${sandbox.id}`)).json();
    // Writes to Toggl's time entries; a report is a POST to a path ending the same way.
    const writes = async () =>
      (await remote()).requests.filter(
        (r: { method: string; path: string }) =>
          r.method !== 'GET' && r.path.includes('/time_entries') && !r.path.startsWith('/reports/'),
      );
    const shot = async (name: string) => {
      const path = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    };
    const synced = async () => {
      const before = (await api.get('/integrations/toggl')).lastSync;
      await api.post('/integrations/toggl/sync');
      await expect
        .poll(async () => (await api.get('/integrations/toggl')).lastSync, { timeout: 60_000 })
        .not.toBe(before);
    };

    await page.goto('/integrations');
    await page.getByLabel('Toggl API token').fill(sandbox.token);
    await page.getByRole('button', { name: 'Find workspaces and people' }).click();
    await page.getByRole('combobox', { name: 'Toggl workspace' }).selectOption(String(sandbox.id));
    // Only the former employee's history: the teammate still in Toggl isn't synced.
    await page.getByRole('button', { name: 'Toggl teammate' }).click();
    await page.getByRole('option', { name: 'Do not sync this person' }).click();
    const former = page.getByRole('button', { name: 'Former Teammate', exact: true });
    await expect(former).toContainText("Don't import");
    await page.getByRole('button', { name: 'Add as former employee' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a former employee' });
    await expect(dialog.getByLabel('Name')).toHaveValue('Former Teammate');
    await expect(dialog.getByLabel('Email')).toHaveValue(formerEmail);
    await dialog.getByLabel('Started, period 1').fill('2015-06-01');
    await dialog.getByLabel('Last day, period 1').fill('2017-03-31');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(former).toContainText('Former Teammate');
    await expect(page.getByRole('button', { name: 'Add as former employee' })).toHaveCount(0);
    const section = page.getByRole('heading', { name: 'Former Toggl users' });
    await section.scrollIntoViewIfNeeded();
    await shot('Former Toggl users desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    await section.scrollIntoViewIfNeeded();
    await shot('Former Toggl users mobile');
    await page.setViewportSize({ width: 1440, height: 1000 });

    await page.getByRole('button', { name: 'Connect and start syncing' }).click();
    await expect(page.getByRole('button', { name: 'Manage connection' })).toBeVisible();
    expect((await api.get('/integrations/toggl')).people).toEqual([
      { personId: formerEmail, userId: sandbox.formerUserId, historyOnly: true },
    ]);
    await expect
      .poll(
        async () => {
          const status = await api.get('/integrations/toggl');
          expect(status.error).toBe('');
          if (!status.historyComplete) await api.post('/integrations/toggl/sync');
          return status.historyComplete;
        },
        { timeout: 60_000, intervals: [500, 1000] },
      )
      .toBe(true);

    // Their history comes in, though they're no longer active; the teammate's doesn't.
    const imported = (await api.get(`/entries?person=${formerEmail}&from=2016-01-01&to=2016-12-31`)).entries;
    expect(imported.map((e: { note: string }) => e.note)).toEqual(['Work before leaving', 'Handover']);
    expect((await me.api.get('/entries?from=2014-01-01&to=2019-12-31')).entries).toEqual([]);
    const person = (await api.get('/people')).people.find((p: { id: string }) => p.id === formerEmail);
    expect(person).toMatchObject({ name: 'Former Teammate', active: false });
    expect(person.employment).toEqual([{ started: '2015-06-01', lastDay: '2017-03-31' }]);

    // Nothing is sent to Toggl for them, even after a change in Timeclock.
    const [first] = imported;
    await api.put(`/entries/${first.id}`, {
      personId: formerEmail,
      startedAt: first.startedAt,
      endedAt: first.endedAt,
      projectId: first.projectId,
      note: 'Edited in Timeclock',
    });
    await synced();
    expect(await writes()).toEqual([]);
    expect((await remote()).entries.find((e: { id: number }) => e.id === 901)?.description).toBe('Work before leaving');
    expect((await api.get('/integrations/toggl')).issues).toEqual([]);

    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await confirmation(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(page.getByLabel('Toggl API token')).toHaveValue('');
  });
});

for (const mobile of [false, true]) {
  test(`an entry on a deleted Toggl project waits in Needs attention${mobile ? ' on mobile' : ''}`, async ({
    adminPerson,
    me,
  }, testInfo) => {
    const { page } = await adminPerson();
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/v1/integrations/toggl', (route) =>
      route.fulfill({
        json: {
          available: true,
          connected: true,
          workspaceId: 42,
          from: '1970-01-01',
          lastSync: new Date().toISOString(),
          nextSync: null,
          error: '',
          historyComplete: true,
          historyThrough: '',
          people: [{ personId: me.id, userId: 123 }],
          issues: [
            {
              entryId: '01a11224-cd64-7720-ac03-c85b11e1f9e5',
              personId: me.id,
              remoteId: 103,
              kind: 'project_unavailable',
              version: 'v1',
              local: { start: '0001-01-01T00:00:00Z', note: '', deleted: true },
              remote: { start: '2024-02-01T15:00:00Z', end: '2024-02-01T16:00:00Z', note: 'Planning', deleted: false },
            },
          ],
        },
      }),
    );
    await page.goto('/integrations');
    await expect(page.getByText('Toggl project was deleted or isn’t visible to the connected account')).toBeVisible();
    await expect(page.getByText('Historical scan complete', { exact: false })).toBeVisible();
    const device = mobile ? 'mobile' : 'desktop';
    await page.screenshot({ path: `/tmp/timeclock-toggl-unavailable-${device}.png`, fullPage: true });
    await testInfo.attach(`Unavailable project ${device}`, {
      path: `/tmp/timeclock-toggl-unavailable-${device}.png`,
      contentType: 'image/png',
    });
  });
}

for (const mobile of [false, true]) {
  test(`an admin chooses the holiday, vacation and sick projects${mobile ? ' on mobile' : ''}`, async ({
    adminPerson,
    me,
  }, testInfo) => {
    const { page } = await adminPerson();
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const people = [{ personId: me.id, userId: 123 }];
    let setup: Record<string, unknown> | undefined;
    await page.route('**/api/v1/integrations/toggl**', async (route) => {
      const req = route.request();
      if (req.url().endsWith('/preview')) {
        await route.fulfill({
          json: {
            workspaces: [{ id: 42, name: 'Trial company', organization_id: 9, admin: true, role: 'admin' }],
            users: [{ user_id: 123, name: 'Trial teammate', email: me.email, inactive: false }],
            projects: [
              { id: 7, name: 'Platform', active: true },
              { id: 21, name: 'Company holiday', active: true },
              { id: 22, name: 'Vacation', active: true },
              { id: 23, name: 'Sick', active: true },
            ],
            suggested: people,
          },
        });
        return;
      }
      if (req.method() === 'PUT') setup = req.postDataJSON();
      const roles = setup
        ? {
            holidayProject: 21,
            holidayFrom: '2026-10-06',
            holidayName: 'Company holiday',
            vacationProject: 22,
            vacationFrom: '2026-10-06',
            vacationName: 'Vacation',
            sickProject: 23,
            sickFrom: '2026-10-06',
            sickName: 'Sick',
          }
        : {};
      await route.fulfill({
        json: {
          available: true,
          connected: true,
          workspaceId: 42,
          from: '1970-01-01',
          lastSync: null,
          nextSync: null,
          error: '',
          historyComplete: true,
          historyThrough: '',
          people,
          ...roles,
          issues: setup
            ? [
                {
                  entryId: '01a11224-cd64-7720-ac03-c85b11e1f9e5',
                  personId: me.id,
                  kind: 'locked',
                  version: '',
                  local: { start: '0001-01-01T00:00:00Z', note: '', deleted: true },
                  remote: { start: '0001-01-01T00:00:00Z', note: '', deleted: true },
                  timeOff: { kind: 'vacation', day: '2026-10-02', hours: 4 },
                },
              ]
            : [],
        },
      });
    });
    await page.goto('/integrations');
    await page.getByRole('button', { name: 'Manage connection' }).click();
    await page.getByRole('button', { name: 'Find workspaces and people' }).click();
    const holiday = page.getByRole('combobox', { name: 'Holiday project' });
    const vacation = page.getByRole('combobox', { name: 'PTO project' });
    const sick = page.getByRole('combobox', { name: 'Sick project' });
    const open = async (box: typeof holiday) => {
      if ((await box.getAttribute('aria-expanded')) !== 'true') {
        await page.locator('label').filter({ has: box }).getByRole('button').click();
      }
      await expect(box).toHaveAttribute('aria-expanded', 'true');
      const listbox = await box.getAttribute('aria-controls');
      return page.getByRole('listbox').and(page.locator(`[id="${listbox}"]`));
    };
    // Found by typing, as a workspace can have many projects.
    const choose = async (box: typeof holiday, typed: string, name: string) => {
      const options = await open(box);
      await box.fill(typed);
      await options.getByRole('option', { name, exact: true }).click();
      await expect(box).toHaveValue(name);
      await expect(box).toHaveAttribute('aria-expanded', 'false');
    };
    await choose(holiday, 'holiday', 'Company holiday');
    await choose(vacation, 'vac', 'Vacation');
    // A project fills one role at a time.
    const sickOptions = await open(sick);
    await expect(sickOptions.getByRole('option', { name: 'Vacation', exact: true })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await sick.press('Escape');
    await expect(sick).toHaveAttribute('aria-expanded', 'false');
    await choose(sick, 'sick', 'Sick');
    const device = mobile ? 'mobile' : 'desktop';
    await sick.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `/tmp/timeclock-toggl-roles-form-${device}.png` });
    await testInfo.attach(`Roles form ${device}`, {
      path: `/tmp/timeclock-toggl-roles-form-${device}.png`,
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'Save connection' }).click();
    await expect.poll(() => setup).toMatchObject({ holidayProject: 21, vacationProject: 22, sickProject: 23 });
    await expect(page.getByText('Vacation, from Oct 6, 2026')).toBeVisible();
    await expect(page.getByText('This day is in a submitted or approved timesheet')).toBeVisible();
    await expect(page.getByText('PTO · 4.00 h · Oct 2, 2026')).toBeVisible();
    expect(await page.locator('body').evaluate((body) => body.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/timeclock-toggl-roles-summary-${device}.png`, fullPage: true });
    await testInfo.attach(`Roles summary ${device}`, {
      path: `/tmp/timeclock-toggl-roles-summary-${device}.png`,
      contentType: 'image/png',
    });
  });
}

for (const mobile of [false, true]) {
  test(`Sync now waits only for Toggl's API limit${mobile ? ' on mobile' : ''}`, async ({
    adminPerson,
    me,
  }, testInfo) => {
    const { page } = await adminPerson();
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const until = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    let status = {
      available: true,
      connected: true,
      workspaceId: 42,
      from: '1970-01-01',
      lastSync: new Date().toISOString(),
      nextSync: until,
      error: 'Sync could not finish: toggl could not be reached: timeout',
      historyComplete: false,
      historyThrough: '2023-09-28',
      people: [{ personId: me.id, userId: 123 }],
      issues: [],
    } as Record<string, unknown>;
    await page.route('**/api/v1/integrations/toggl', (route) => route.fulfill({ json: status }));
    await page.goto('/integrations');
    const syncNow = page.getByRole('button', { name: 'Sync now' });
    // Any other failure can be retried at once.
    await expect(syncNow).toBeEnabled();
    const device = mobile ? 'mobile' : 'desktop';
    await page.screenshot({ path: `/tmp/timeclock-sync-now-error-${device}.png`, fullPage: true });
    await testInfo.attach(`Sync now after an error ${device}`, {
      path: `/tmp/timeclock-sync-now-error-${device}.png`,
      contentType: 'image/png',
    });
    // Toggl's API limit holds it back, and says until when.
    status = { ...status, error: 'Toggl’s API limit was reached. Sync will retry later.', rateLimitedUntil: until };
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sync now' })).toBeDisabled();
    await expect(page.getByText(/Sync now is available after/)).toBeVisible();
    await page.screenshot({ path: `/tmp/timeclock-sync-now-limited-${device}.png`, fullPage: true });
    await testInfo.attach(`Sync now while rate-limited ${device}`, {
      path: `/tmp/timeclock-sync-now-limited-${device}.png`,
      contentType: 'image/png',
    });
  });
}
