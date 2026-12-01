// @ts-check
const { test, expect } = require('@playwright/test');

for (const [locale, pathname] of [
  ['ko', '/'],
  ['en', '/en/'],
  ['ja', '/ja/'],
]) {
  test.describe(`${locale} skills section`, () => {
    const pickerName = { ko: '기술 분야', en: 'Skill category', ja: 'スキル分野' }[locale];

    test('jumps to each mobile category and follows horizontal scrolling', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(pathname);
      const grid = page.locator('#skill-radar-grid');
      const headings = grid.getByRole('heading', { level: 3 });
      const picker = page.getByRole('combobox', { name: pickerName });
      await expect(picker).toBeVisible();
      const titles = await headings.allTextContents();
      expect(titles.length).toBeGreaterThan(1);
      await expect(picker.locator('option')).toHaveText(titles);
      await picker.focus();
      await picker.press('End');
      await expect(headings.last()).toBeInViewport({ ratio: 1 });
      for (const [index, title] of titles.entries()) {
        await picker.selectOption({ label: title });
        await expect(headings.nth(index)).toBeInViewport({ ratio: 1 });
        await expect(picker).toHaveValue(await headings.nth(index).getAttribute('id'));
      }
      await grid.hover();
      await page.mouse.wheel(-3000, 0);
      await expect(picker).toHaveValue(await headings.first().getAttribute('id'));

      await page.setViewportSize({ width: 1280, height: 900 });
      await expect(picker).toBeHidden();
    });

    test.describe('without JavaScript on a phone', () => {
      test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });

      test('reads every category from top to bottom and retains the evidence links', async ({
        page,
      }) => {
        await page.goto(pathname);
        const grid = page.locator('#skill-radar-grid');
        const cards = await grid.locator('.skill-domain-card').all();
        expect(cards.length).toBeGreaterThan(1);
        let previousBottom = 0;
        for (const card of cards) {
          const box = await card.boundingBox();
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(390);
          expect(box.y).toBeGreaterThan(previousBottom);
          previousBottom = box.y + box.height;
        }
        await expect(grid.locator('a[href^="#career-"]').first()).toBeVisible();
      });
    });

    test('follows a skill to its earlier role and restores that role on reload', async ({
      page,
    }) => {
      await page.goto(pathname);
      const link = page.locator('#skills a[href^="#career-"]').first();
      const fragment = await link.getAttribute('href');
      expect(fragment).toBeTruthy();
      const heading = page.locator(fragment);
      await link.focus();
      await link.press('Enter');
      await expect(heading).toBeFocused();
      await expect(page.locator('.timeline-more-btn')).toHaveAttribute('aria-expanded', 'true');
      await page.reload();
      await expect(heading).toBeVisible();
      await expect(heading).toBeFocused();
      await expect(
        heading.locator('xpath=ancestor::li[1]').locator('.timeline-details')
      ).toBeVisible();
    });

    test('shows every skill as a visible tag without search or accordion', async ({ page }) => {
      await page.goto(pathname, { waitUntil: 'domcontentloaded' });
      const grid = page.locator('#skill-radar-grid');
      const cards = grid.locator('.skill-domain-card');
      await expect(cards.first()).toBeVisible({ timeout: 15000 });

      await expect(page.locator('#skill-search-input, #skill-search-count')).toHaveCount(0);
      await expect(grid.locator('[aria-expanded], [role="button"], .skill-panel')).toHaveCount(0);

      for (const card of await cards.all()) {
        const heading = card.getByRole('heading', { level: 3 });
        await expect(heading).toBeVisible();
        const list = card.getByRole('list', { name: await heading.innerText() });
        const items = list.locator('.skill-item');
        await expect(items.first()).toBeVisible();
        for (const item of await items.all()) {
          await expect(item).toBeVisible();
          await expect(item).toHaveAttribute('data-skill', (await item.innerText()).trim());
        }
      }
    });
  });
}
