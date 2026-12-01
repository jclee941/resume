const { test, expect } = require('@playwright/test');

const locales = [
  { path: '/', lang: 'ko', more: (count) => `프로젝트 ${count}개 더 보기`, less: '접기' },
  { path: '/en/', lang: 'en', more: (count) => `Show ${count} more projects`, less: 'Show fewer' },
  { path: '/ja/', lang: 'ja', more: (count) => `他${count}件のプロジェクトを表示`, less: '閉じる' },
];

for (const locale of locales) {
  for (const width of [390, 1440]) {
    test(`${locale.lang} remaining counts match visible cards at ${width}px`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(locale.path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
      const cards = page.locator('#project-list .project-item');
      const visibleCards = page.locator('#project-list .project-item:visible');
      const button = page.locator('.project-more-btn');
      const total = await cards.count();
      const initialIds = await visibleCards.evaluateAll((items) => items.map((item) => item.id));
      const initialHidden = total - initialIds.length;
      expect(initialHidden).toBeGreaterThan(0);
      await expect(button).toHaveText(locale.more(initialHidden));
      const observations = [
        { stage: 'initial', total, visible: initialIds.length, hidden: initialHidden },
      ];

      for (const chip of await page.locator('.role-chip').all()) {
        const role = await chip.getAttribute('data-role-filter');
        const matches = await cards.evaluateAll(
          (items, selected) =>
            items
              .filter((item) => item.getAttribute('data-role')?.split(/\s+/).includes(selected))
              .map((item) => item.id),
          role
        );
        const expectedIds = [...new Set([...initialIds, ...matches])].sort();
        const remaining = total - expectedIds.length;
        await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
        await expect(visibleCards).toHaveCount(expectedIds.length);
        expect(
          await visibleCards.evaluateAll((items) => items.map((item) => item.id).sort())
        ).toEqual(expectedIds);
        await expect(page.locator('#case-studies')).toBeVisible();
        observations.push({ stage: role, total, visible: expectedIds.length, hidden: remaining });

        if (remaining === 0) {
          await expect(button).toBeHidden();
        } else {
          await expect(button).toHaveText(locale.more(remaining));
          await button.scrollIntoViewIfNeeded();
          await info.attach(`${locale.lang}-${role}-${width}`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
          await button.click();
          await expect(visibleCards).toHaveCount(total);
          await expect(button).toHaveText(locale.less);
          await chip.click();
          await expect(chip).toHaveAttribute('aria-pressed', 'false');
          await expect(button).toHaveAttribute('aria-expanded', 'true');
          await expect(visibleCards).toHaveCount(total);
          await chip.click();
          await expect(button).toHaveText(locale.less);
          await button.click();
          await expect(visibleCards).toHaveCount(expectedIds.length);
          await expect(button).toHaveText(locale.more(remaining));
        }

        await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'false');
        await expect(button).toHaveAttribute('aria-expanded', 'false');
        await expect(button).toHaveText(locale.more(initialHidden));
        expect(await visibleCards.evaluateAll((items) => items.map((item) => item.id))).toEqual(
          initialIds
        );
      }
      await info.attach('counts', {
        body: JSON.stringify(observations, null, 2),
        contentType: 'application/json',
      });
    });
  }
}
