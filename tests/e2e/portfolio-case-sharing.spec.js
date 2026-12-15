const { test, expect } = require('@playwright/test');
const { SHARE_CASE_IDS } = require('../../apps/portfolio/lib/hero-content-data');

const cases = [
  ['security-operations', SHARE_CASE_IDS.securityOperations],
  ['finance-contract', 'finance-contract'],
];
const locales = ['ko', 'en', 'ja'];
const home = (locale) => (locale === 'ko' ? '/' : `/${locale}/`);

for (const [slug, id] of cases) {
  test.describe(slug, () => {
    test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    test('serves the same readable case and localized preview across languages', async ({
      page,
      request,
    }, testInfo) => {
      await page.goto('/');
      const detail = page.locator(`#case-${id}`);
      await detail.locator('summary').click();
      const expectedTitle = await detail.locator('.case-study__title').innerText();
      await detail.locator('a.case-permalink').click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(expectedTitle);
      for (const locale of locales) {
        await page.locator(`a[hreflang="${locale}"]`).click();
        const path = `${home(locale)}cases/${slug}/`;
        expect(new URL(page.url()).pathname).toBe(path);
        const head = await request.head(path, { headers: { 'Accept-Language': 'de-DE' } });
        expect(head.headers()['content-language']).toBe(locale);
        const title = await page.getByRole('heading', { level: 1 }).innerText();
        await expect(page).toHaveTitle(title);
        await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
        await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0);
        await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
          'href',
          `https://resume.jclee.me/cases/${slug}/`
        );
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(page.locator('main')).toHaveAttribute('id', `case-${id}`);
        const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
        expect(new URL(canonical).pathname).toBe(path);
        await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', canonical);
        for (const selector of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) {
          await expect(page.locator(selector)).toHaveAttribute('content', title);
        }
        const description = await page
          .locator('meta[property="og:description"]')
          .getAttribute('content');
        expect(description.length).toBeGreaterThan(10);
        expect([
          ...new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(description),
        ]).toHaveLength(1);
        await expect(page.locator('meta[name="twitter:description"]')).toHaveAttribute(
          'content',
          description
        );
        const image = await page.locator('meta[property="og:image"]').getAttribute('content');
        await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', image);
        const png = await request.get(new URL(image).pathname);
        expect(png.headers()['content-type']).toContain('image/png');
        const bytes = await png.body();
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
        if (slug === 'finance-contract') {
          await page.getByRole('radio').last().check();
          await expect(page.locator('.finance-example:visible')).toHaveCount(1);
          await expect(page.locator('.finance-example:visible')).toContainText(
            'product.unitPriceKRW'
          );
        }
        await page.screenshot({ path: testInfo.outputPath(`${slug}-${locale}.png`) });
      }
      await page.locator('header > a').click();
      expect(new URL(page.url()).hash).toBe(`#case-${id}`);
      await page.goBack();
      await expect(page.locator('main')).toHaveAttribute('id', `case-${id}`);
    });
  });
}

test('copies the crawler-visible address directly from the operations dialog', async ({
  page,
  context,
}, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/en/');
  const detail = page.locator(`#case-${SHARE_CASE_IDS.securityOperations}`);
  await detail.locator('summary').click();
  await detail.getByRole('button', { name: 'Review details' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Copy case link/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    new URL('/en/cases/security-operations/', page.url()).href
  );
  await expect(dialog.getByRole('status')).toHaveText('Link copied.');
  await dialog.locator('.project-links').screenshot({ path: testInfo.outputPath('copied.png') });
  await dialog.locator('.case-permalink').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goBack();
  await expect(dialog.locator('.case-permalink')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail.getByRole('button', { name: 'Review details' })).toBeFocused();
});
