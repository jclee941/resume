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
