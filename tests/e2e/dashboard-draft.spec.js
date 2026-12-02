// @ts-check
const { test, expect } = require('@playwright/test');

const origin = 'http://dashboard.test';
const stored = { resume: { name: 'Stored' }, meta: { targetResumeId: 'stored-target' } };

test.beforeEach(async ({ page }) => {
  const { serveStatic } = await import('../../apps/job-dashboard/src/views/dashboard.js');
  const response = await serveStatic('/dashboard');
  const body = await response.text();
  await page.route('**/*', async (route) => {
    const { origin: host, pathname } = new URL(route.request().url());
    expect(host).toBe(origin);
    expect(route.request().method()).toBe('GET');
    if (pathname === '/job/') {
      return route.fulfill({ body, headers: Object.fromEntries(response.headers) });
    }
    const reads = {
      '/job/api/stats': { byStatus: {} },
      '/job/api/applications': { applications: [] },
      '/job/api/auto-apply/status': { enabled: false, liveStartEnabled: false },
      '/job/api/auth/status': { status: {} },
      '/job/api/automation/profile-sync/history': { history: [] },
      '/job/api/resume/master': stored,
    };
    expect(Object.keys(reads)).toContain(pathname);
    await route.fulfill({ json: reads[pathname] });
  });
  await page.goto(`${origin}/job/`);
  await expect(page.locator('#targetResumeId')).toHaveValue('stored-target');
});

for (const source of ['paste', 'file']) {
  test(`preview preserves the ${source} draft for the next sync`, async ({ page }) => {
    const payload = page.getByLabel('원본 이력서 JSON');
    const target = page.getByLabel('원티드 이력서 ID');
    const draft = { personal: { name: 'Unsaved' } };
    if (source === 'file') {
      await page.getByLabel('이력서 JSON 파일 불러오기').setInputFiles({
        name: 'draft.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(draft)),
      });
      await expect(payload).toHaveValue(JSON.stringify(draft, null, 2));
    } else {
      await payload.fill(JSON.stringify(draft));
    }
    const rawDraft = await payload.inputValue();
    await target.fill('draft-target');
    const requests = [];
    await page.route('**/api/automation/profile-sync', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    });
    await page.route('**/api/automation/profile-sync/history?*', (route) =>
      route.fulfill({ json: { history: [{ status: 'preview-received' }] } })
    );
    const preview = page.locator('#resumeDryRunBtn');
    await preview.click();
    await expect(page.locator('#resumeSyncHistory')).toContainText('preview-received');
    await expect(preview).toBeEnabled();
    await expect(payload).toHaveValue(rawDraft);
    await expect(target).toHaveValue('draft-target');
    const sync = page.locator('#resumeSyncBtn');
    await sync.click();
    await expect(sync).toBeEnabled();
    expect(requests).toEqual(
      [true, false].map((dryRun) => ({
        dryRun,
        resumeId: 'master',
        platforms: ['wanted'],
        targetResumeId: 'draft-target',
        ssotData: draft,
      }))
    );
  });
}

for (const change of ['edit', 'switch key', 'refresh again']) {
  test(`a pending master read respects ${change}`, async ({ page }) => {
    const payload = page.getByLabel('원본 이력서 JSON');
    const key = page.getByLabel('원본 이력서 키');
    const target = page.getByLabel('원티드 이력서 ID');
    const oldRequest = Promise.withResolvers();
    await page.route('**/api/resume/master?resumeId=master', (route) => oldRequest.resolve(route), {
      times: 1,
    });
    const pending = page.evaluate('loadResumeSyncState()');
    const oldRoute = await oldRequest.promise;
    let expected = stored;
    if (change === 'edit') {
      expected = { resume: { name: 'Typing' }, meta: { targetResumeId: 'typed-target' } };
      await payload.fill(JSON.stringify(expected.resume, null, 2));
      await target.fill(expected.meta.targetResumeId);
    } else if (change === 'switch key') {
      await key.fill('second');
    } else {
      expected = { resume: { name: 'Fresh' }, meta: { targetResumeId: 'fresh-target' } };
      await page.route('**/api/resume/master?resumeId=master', (route) =>
        route.fulfill({ json: expected })
      );
      await page
        .getByRole('toolbar', { name: '이력서 동기화 도구' })
        .getByRole('button', { name: '새로고침' })
        .click();
      await expect(target).toHaveValue('fresh-target');
    }
    await oldRoute.fulfill({
      json: { resume: { name: 'Late' }, meta: { targetResumeId: 'late-target' } },
    });
    await pending;
    await expect(payload).toHaveValue(JSON.stringify(expected.resume, null, 2));
    await expect(target).toHaveValue(expected.meta.targetResumeId);
    await expect(page.locator('#masterResumeLoadState')).not.toContainText('불러오는 중');
  });
}

test('save refreshes a persisted draft and preserves subsequent edits during a second save', async ({
  page,
}) => {
  const payload = page.getByLabel('원본 이력서 JSON');
  const target = page.getByLabel('원티드 이력서 ID');
  const save = page.locator('#saveResumeBtn');
  const received = Promise.withResolvers();
  let writes = 0;
  await page.route('**/api/resume/master', (route) => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON().ssotData.name).toBe('Save me');
    if (++writes === 2) return received.resolve(route);
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/resume/master?*', (route) =>
    route.fulfill({
      json: { resume: { name: 'Save me' }, meta: { targetResumeId: 'persisted-target' } },
    })
  );
  await payload.fill('{"name":"Save me"}');
  await save.click();
  await expect(target).toHaveValue('persisted-target');
  await expect(save).toBeEnabled();
  await save.click();
  const delayed = await received.promise;
  await payload.fill('{"name":"Next draft"}');
  await target.fill('next-target');
  await delayed.fulfill({ json: { success: true } });
  await expect(save).toBeEnabled();
  await expect(payload).toHaveValue('{"name":"Next draft"}');
  await expect(target).toHaveValue('next-target');
});

test('logging in after a search 401 preserves the staged profile', async ({ page }) => {
  const payload = page.getByLabel('원본 이력서 JSON');
  const target = page.getByLabel('원티드 이력서 ID');
  await payload.fill('{"name":"Staged"}');
  await target.fill('staged-target');
  await page.route('**/api/automation/search', (route) =>
    route.fulfill({ status: 401, json: { error: 'Unauthorized' } })
  );
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { success: true } }));
  await page.route('**/api/automation/profile-sync/history?*', (route) =>
    route.fulfill({ json: { history: [{ status: 'after-login' }] } })
  );
  page.once('dialog', (dialog) => dialog.accept('synthetic-token'));
  await page.locator('#searchBtn').click();
  await expect(page.locator('#resumeSyncHistory')).toContainText('after-login');
  await expect(payload).toHaveValue('{"name":"Staged"}');
  await expect(target).toHaveValue('staged-target');
});
