const { test, expect } = require('@playwright/test');

const locales = [
  { path: '/', lang: 'ko', more: (count) => `프로젝트 ${count}개 더 보기`, less: '접기' },
  { path: '/en/', lang: 'en', more: (count) => `Show ${count} more projects`, less: 'Show fewer' },
  { path: '/ja/', lang: 'ja', more: (count) => `他${count}件のプロジェクトを表示`, less: '閉じる' },
];

for (const locale of locales) {
  test(`${locale.lang} restores topic links, history and the original list`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${locale.path}?ref=portfolio#projects`);
    await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
    const cards = page.locator('#project-list .project-item');
    const original = await cards.evaluateAll((items) =>
      items.map((item) => ({
        id: item.id,
        roles: (item.getAttribute('data-role') || '').split(/\s+/),
        extra: item.hasAttribute('data-project-extra'),
      }))
    );
    const chip = (id) => page.locator(`button[data-role-filter="${id}"]`);
    async function expectSelection(id) {
      const matches = original.filter((item) => item.roles.includes(id));
      const rest = original.filter((item) => !item.roles.includes(id));
      await expect(page.locator('.role-chip[aria-pressed="true"]')).toHaveCount(id ? 1 : 0);
      if (id) await expect(chip(id)).toHaveAttribute('aria-pressed', 'true');
      expect(await cards.evaluateAll((items) => items.map((item) => item.id))).toEqual(
        [...matches, ...rest].map((item) => item.id)
      );
      const remaining = rest.filter((item) => item.extra).length;
      if (remaining)
        await expect(page.locator('.project-more-btn')).toHaveText(locale.more(remaining));
      else await expect(page.locator('.project-more-btn')).toBeHidden();
    }
    await chip('infra').click();
    await expect(page).toHaveURL(/\?ref=portfolio&topic=infra#projects$/);
    await expectSelection('infra');
    await chip('security').click();
    await expectSelection('security');
    await chip('security').click();
    await expect(page).toHaveURL(/\?ref=portfolio#projects$/);
    await expectSelection(null);
    await page.goBack();
    await expectSelection('security');
    await page.goBack();
    await expectSelection('infra');
    await page.goForward();
    await expectSelection('security');
    await page.reload();
    await expectSelection('security');
    await page.goto(`${locale.path}?topic=infra#projects`);
    await expectSelection('infra');
    const target = original.find((item) => item.extra).id;
    await page.goto(`${locale.path}?topic=infra#${target}`);
    await expect(chip('infra')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`#${target} h3`)).toBeFocused();
    const next = locale.lang === 'en' ? 'ja' : 'en';
    const destination = `/${next}/?topic=infra#${target}`;
    const language = page.locator(`.lang-link[hreflang="${next}"]:visible`);
    await expect(language).toHaveAttribute('href', destination);
    await language.click();
    await expect(page).toHaveURL(destination);
    await expect(page.locator(`#${target} h3`)).toBeFocused();
    await expect(chip('infra')).toHaveAttribute('aria-pressed', 'true');
    await page.goto(`${locale.path}?topic=unknown#projects`);
    await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
    await expectSelection(null);
  });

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
