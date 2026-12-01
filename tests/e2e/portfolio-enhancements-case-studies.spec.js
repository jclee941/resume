// @ts-check
const { test, expect } = require('@playwright/test');
const { CASE_STUDIES } = require('../../apps/portfolio/lib/hero-content-data');
const { HERO_CONTENT, loadMaster } = require('./fixtures/owner-copy');
test.use({ reducedMotion: 'reduce' });

const locales = /** @type {const} */ ([
  ['ko', '/'],
  ['en', '/en/'],
  ['ja', '/ja/'],
]);
for (const [locale, path] of locales) {
  test(`${locale}: all independent cases open localized details and restore focus`, async ({
    page,
  }, testInfo) => {
    await page.goto(path);
    await expect(page.locator('#case-studies')).toBeVisible();
    await expect(page.locator('#case-studies details[data-case-id]')).toHaveCount(8);
    await expect(page.locator('.project-more-btn')).toHaveAttribute('aria-expanded', 'false');
    const projects = loadMaster(locale).personalProjects;
    for (const item of CASE_STUDIES) {
      const detail = page.locator(`#case-${item.id}`);
      await detail.locator('summary').click();
      const launcher = detail.locator('.case-study__open');
      await launcher.click();
      const dialog = page.locator('.deep-dive-overlay.active');
      await expect(dialog.locator('.deep-dive-header__title')).toHaveText(item.titles[locale]);
      await expect(dialog).toContainText(item.decisions[locale]);
      if (!item.career) {
        const project = projects.find((entry) => entry.id === item.sourceId);
        expect(project?.businessImpact).toEqual(expect.stringMatching(/\S/));
        await expect(detail.locator('.case-study__outcomes li')).toHaveText(project.businessImpact);
        await expect(dialog.locator('.achievements-list__text')).toHaveText(project.businessImpact);
      }
      await expect(dialog.locator('.architecture-steps')).toBeVisible();
      await expect(dialog.locator('.deep-dive-close')).toBeFocused();
      await expect(dialog).toHaveCSS('opacity', '1');
      await expect(dialog.locator('.deep-dive-panel')).toHaveCSS('opacity', '1');
      await page.screenshot({ path: testInfo.outputPath(`case-${locale}-${item.id}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(launcher).toBeFocused();
      await detail.locator('summary').click();
    }
    await page.screenshot({ path: testInfo.outputPath(`cases-${locale}.png`), fullPage: true });
  });
}

for (const [locale, path] of locales) {
  test(`${locale}: career link opens the financial contract example`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
    const link = page.locator('.timeline-node a[href="#finance-response"]');
    await link.click();
    const detail = page.locator('#case-finance-contract');
    await expect(detail).toHaveAttribute('open', '');
    await expect(detail.getByRole('radio').first()).toBeChecked();
    await detail.getByRole('radio').last().check();
    await expect(detail.locator('.finance-example:visible')).toContainText('product.unitPriceKRW');
  });

  test(`${locale}: keyboard compares financial response contracts without JavaScript`, async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      locale: 'ko-KR',
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await context.newPage();
      await page.goto(new URL(path, testInfo.project.use.baseURL).href);
      const link = page.locator('.timeline-node a[href="#finance-response"]');
      await link.focus();
      await page.keyboard.press('Enter');
      const detail = page.locator('#case-finance-contract');
      await expect(detail).toHaveAttribute('open', '');
      const result = detail.locator('.finance-example:visible');
      await expect(result).toHaveCount(1);
      await expect(result).toContainText('3,600 KRW');
      const radios = detail.getByRole('radio');
      await radios.first().focus();
      await page.keyboard.press('ArrowRight');
      await expect(radios.last()).toBeChecked();
      await expect(result).toHaveCount(1);
      await expect(result.locator('pre')).toContainText('"priceKRW"');
      await expect(result).toContainText('product.unitPriceKRW');
      await expect(result).not.toContainText('3,600 KRW');
      await expect(detail).toHaveJSProperty(
        'scrollWidth',
        await detail.evaluate((el) => el.clientWidth)
      );
      await detail.screenshot({ path: testInfo.outputPath(`finance-${locale}-changed.png`) });
      await page.keyboard.press('ArrowLeft');
      await expect(result).toContainText('3,600 KRW');
    } finally {
      await context.close();
    }
  });
}

test('career summaries open build and operations and preserve the case across locale changes', async ({
  page,
}) => {
  await page.goto('/');
  for (const item of CASE_STUDIES.filter((entry) => entry.career).slice(0, 2)) {
    const link = page.locator(`.featured-career [data-case-link="${item.id}"]`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator('.deep-dive-overlay.active .deep-dive-header__title')).toHaveText(
      item.titles.ko
    );
    await page.keyboard.press('Escape');
    await expect(link).toBeFocused();
  }
  const selected = CASE_STUDIES[1];
  await page.locator('a.lang-link[hreflang="en"]:visible').click();
  await expect(page).toHaveURL(new RegExp(`/en/#case-${selected.id}$`));
  await expect(page.locator(`#case-${selected.id}`)).toHaveAttribute('open', '');
});

test('Back closes the career-launched case and restores its launcher', async ({ page }) => {
  await page.goto('/');
  const link = page.locator('.featured-career [data-case-link]').first();
  await link.click();
  await expect(page.locator('.deep-dive-overlay.active')).toBeVisible();
  await page.goBack();
  await expect(page.locator('.deep-dive-overlay.active')).toHaveCount(0);
  await expect(link).toBeFocused();
});

test('case dialog remains readable at phone width', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/ja/');
  await page.locator('.featured-career [data-case-link]').first().click();
  const dialog = page.locator('.deep-dive-overlay.active');
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(dialog.locator('.deep-dive-panel')).toHaveCSS('opacity', '1');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('case-ja-phone.png') });
  await page.keyboard.press('Escape');
  await expect(page.locator('.featured-career [data-case-link]').first()).toBeFocused();
});

test('all case content remains readable without JavaScript', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(new URL('/en/', testInfo.project.use.baseURL).href);
  for (const item of CASE_STUDIES) {
    const detail = page.locator(`#case-${item.id}`);
    await detail.locator('summary').click();
    await expect(detail.locator('.case-study__description')).toBeVisible();
    await expect(detail.locator('.case-study__decisions')).toHaveText(item.decisions.en);
    await expect(detail.locator('.case-study__open')).toBeHidden();
  }
  await context.close();
});

test('mobile primary CTA keeps readable text on accent background', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const primaryAction = page
    .locator('.hero-cta')
    .getByRole('link', { name: HERO_CONTENT.ko.actions[0] });
  await expect(primaryAction).toBeVisible();
  const styles = await primaryAction.evaluate((element) => {
    const computed = window.getComputedStyle(element);
    return { color: computed.color, backgroundImage: computed.backgroundImage };
  });
  expect(styles.backgroundImage).toContain('linear-gradient');
  expect(styles.color).toBe('rgb(15, 17, 21)');
});
