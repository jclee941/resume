const { test, expect } = require('@playwright/test');
const { requestOptions, skipIfLocalRateLimited } = require('./pwa-helpers.js');

test.describe('Progressive Web App (PWA)', () => {
  test('should serve Service Worker script', async ({ request }, testInfo) => {
    const response = await request.get('/sw.js', requestOptions(testInfo));
    skipIfLocalRateLimited(response, '/sw.js', testInfo);

    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toContain('javascript');

    // Check cache headers
    const cacheControl = response.headers()['cache-control'];
    expect(cacheControl).toContain('must-revalidate');

    const swCode = await response.text();

    // Check Service Worker contains required features
    expect(swCode).toContain('install');
    expect(swCode).toContain('activate');
    expect(swCode).toContain('fetch');
    expect(swCode).toContain('CACHE_NAME');
  });

  test('activates, controls the first visit and caches the locale manifests without reloading', async ({
    page,
  }) => {
    test.skip(process.env.SKIP_SERVICE_WORKER_TESTS === 'true', 'SW tests explicitly disabled');
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    await page.goto('/');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return [registration?.active?.state, navigator.serviceWorker.controller?.state];
        })
      )
      .toEqual(['activated', 'activated']);
    expect(navigations).toBe(1);

    const cached = await page.evaluate(async () => {
      const paths = ['/', '/manifest.json', '/manifest_en.json', '/manifest_ja.json'];
      return Promise.all(paths.map(async (path) => (await caches.match(path))?.ok ?? false));
    });
    expect(cached).toEqual([false, true, true, true]);
  });

  test('Service Worker should have Service-Worker-Allowed header', async ({
    request,
  }, testInfo) => {
    const response = await request.get('/sw.js', requestOptions(testInfo));
    skipIfLocalRateLimited(response, '/sw.js', testInfo);

    const swAllowed = response.headers()['service-worker-allowed'];
    expect(swAllowed).toBe('/');
  });
});
