// @ts-check
const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  const { serveStatic } = await import('../../apps/job-dashboard/src/views/dashboard.js');
  const response = await serveStatic('/dashboard');
  const body = await response.text();
  await page.route('http://dashboard.test/job/', (route) =>
    route.fulfill({ body, headers: Object.fromEntries(response.headers) })
  );
  await page.route('http://dashboard.test/job/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const reads = {
      '/job/api/stats': { totalApplications: 1, byStatus: { withdrawn: 1 }, successRate: 0 },
      '/job/api/applications': {
        applications: [
          { id: 'job-1', company: 'Fixture', source: 'greenhouse', status: 'withdrawn' },
        ],
      },
      '/job/api/auto-apply/status': { enabled: false, liveStartEnabled: false },
      '/job/api/auth/status': { status: {} },
      '/job/api/automation/profile-sync/history': { history: [] },
      '/job/api/resume/master': { resume: {} },
    };
    if (!(pathname in reads) || route.request().method() !== 'GET') {
      throw new Error(`Unexpected dashboard request ${route.request().method()} ${pathname}`);
    }
    await route.fulfill({ json: reads[pathname] });
  });
});

test('an imported application retains its source and status when filtered', async ({ page }) => {
  await page.goto('http://dashboard.test/job/');
  const row = page.getByRole('row').filter({ hasText: 'Fixture' });
  await expect(row).toContainText('greenhouse');
  await expect(row.getByRole('combobox')).toHaveValue('withdrawn');
  await page.getByRole('combobox', { name: '상태 필터' }).selectOption('applied');
  await expect(page.locator('#applications')).toContainText('검색 조건과 일치하는 기록이 없습니다');
  await page.getByRole('combobox', { name: '상태 필터' }).selectOption('withdrawn');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '메모 수정' }).click();
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(1);
  await expect(page.getByRole('dialog').getByRole('textbox', { name: '메모' })).toBeEditable();
});

for (const state of [
  { enabled: false, liveStartEnabled: false, status: 200, label: '자동지원 꺼짐', disabled: true },
  {
    enabled: true,
    liveStartEnabled: true,
    status: 200,
    label: '자동지원 실행 요청',
    disabled: false,
  },
  {
    enabled: true,
    liveStartEnabled: false,
    status: 200,
    label: '자동지원 실행 불가',
    disabled: true,
  },
  {
    enabled: true,
    liveStartEnabled: undefined,
    status: 200,
    label: '자동지원 상태 확인 불가',
    disabled: true,
  },
  {
    enabled: false,
    liveStartEnabled: undefined,
    status: 503,
    label: '자동지원 상태 확인 불가',
    disabled: true,
  },
]) {
  test(`live start control reflects ${state.label} for HTTP ${state.status}`, async ({ page }) => {
    await page.route('**/api/auto-apply/status', (route) =>
      route.fulfill({
        status: state.status,
        json: { enabled: state.enabled, liveStartEnabled: state.liveStartEnabled },
      })
    );
    await page.goto('http://dashboard.test/job/');
    const button = page.getByRole('button', { name: state.label });
    await expect(button).toBeEnabled({ enabled: !state.disabled });
    await expect(page.locator('#dryRunBtn')).toBeEnabled();
  });
}

test('a dry-run receipt identifies the request without reporting a completed run', async ({
  page,
}) => {
  await page.route('**/api/auto-apply/start', (route) => {
    expect(route.request().postDataJSON()).toEqual({ dryRun: true });
    return route.fulfill({ status: 202, json: { success: true, instanceId: 'dry-test' } });
  });
  await page.goto('http://dashboard.test/job/');
  await page.getByRole('button', { name: '자동지원 테스트' }).click();
  await expect(page.locator('#automationMessage')).toHaveText(
    '자동지원 테스트 시작 요청을 접수했습니다. (실행 ID dry-test)'
  );
});

for (const result of [
  {
    status: 200,
    json: { success: true, status: 'partial', inserted: 2 },
    text: '일부 검색어를 조회하지 못했습니다. 원티드 검색 결과에서 새 공고 2건을 저장했습니다.',
  },
  {
    status: 200,
    json: { success: true, status: 'completed', inserted: 0 },
    text: '원티드 검색 결과에서 새 공고 0건을 저장했습니다.',
  },
  {
    status: 502,
    json: { success: false },
    text: '❌ 검색 실패: 원티드 검색 결과를 불러오지 못했습니다.',
  },
]) {
  test(`search result reflects ${result.json.status || result.status}`, async ({ page }) => {
    await page.route('**/api/automation/search', (route) =>
      route.fulfill({ status: result.status, json: result.json })
    );
    await page.goto('http://dashboard.test/job/');
    await page.locator('#searchBtn').click();
    await expect(page.locator('#automationMessage')).toHaveText(result.text);
  });
}

for (const state of [
  { result: 'accepted', status: 200, text: '로그인했습니다. 작업을 다시 요청하세요.' },
  {
    result: 'rejected',
    status: 401,
    text: '관리자 인증에 실패했습니다. 작업을 다시 요청해 로그인하세요.',
  },
  {
    result: 'cancelled',
    status: 0,
    text: '관리자 인증을 취소했습니다. 작업을 실행하려면 다시 로그인하세요.',
  },
]) {
  test(`expired search session reflects ${state.result} login without replay`, async ({ page }) => {
    let searches = 0;
    let logins = 0;
    await page.route('**/api/automation/search', (route) => {
      searches++;
      return route.fulfill({ status: 401, json: {} });
    });
    await page.route('**/api/auth/login', (route) => {
      logins++;
      return route.fulfill({ status: state.status, json: {} });
    });
    page.once('dialog', (dialog) => (state.status ? dialog.accept('fixture') : dialog.dismiss()));
    await page.goto('http://dashboard.test/job/');
    await page.locator('#searchBtn').click();
    await expect(page.locator('#automationMessage')).toHaveText(state.text);
    expect(searches).toBe(1);
    expect(logins).toBe(state.status ? 1 : 0);
    await expect(page.locator('#applyBtn')).toBeDisabled();
  });
}

test('an old availability response cannot enable live start after login cancellation', async ({
  page,
}) => {
  const statusRequest = new Promise((resolve) => page.route('**/api/auto-apply/status', resolve));
  await page.route('**/api/automation/search', (route) => route.fulfill({ status: 401, json: {} }));
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.goto('http://dashboard.test/job/', { waitUntil: 'domcontentloaded' });
  const oldRead = await statusRequest;
  await page.locator('#searchBtn').click();
  await expect(page.locator('#automationMessage')).toContainText('취소');
  await oldRead.fulfill({ json: { enabled: true, liveStartEnabled: true } });
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#applyBtn')).toBeDisabled();
  await expect(page.locator('#applyBtn')).toHaveText('자동지원 로그인 필요');
});

test('live start stays disabled while login refreshes availability after a 401', async ({
  page,
}) => {
  let reads = 0;
  let starts = 0;
  const refreshed = new Promise((resolve) =>
    page.route('**/api/auto-apply/status', (route) => {
      if (++reads === 1) return route.fulfill({ json: { enabled: true, liveStartEnabled: true } });
      resolve(route);
    })
  );
  await page.route('**/api/auto-apply/start', (route) => {
    starts++;
    return route.fulfill({ status: 401, json: {} });
  });
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { success: true } }));
  page.once('dialog', (dialog) => dialog.accept('fixture'));
  await page.goto('http://dashboard.test/job/');
  await page.getByRole('button', { name: '자동지원 실행 요청' }).click();
  const latest = await refreshed;
  await expect(page.locator('#automationMessage')).toHaveText(
    '로그인했습니다. 작업을 다시 요청하세요.'
  );
  await expect(page.locator('#applyBtn')).toBeDisabled();
  await latest.fulfill({ json: { enabled: false, liveStartEnabled: false } });
  await expect(page.getByRole('button', { name: '자동지원 꺼짐' })).toBeDisabled();
  expect(starts).toBe(1);
});
