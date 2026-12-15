// @ts-check
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { CASE_STUDIES } = require('../../apps/portfolio/lib/hero-content-data');

for (const [lang, path] of [
  ['ko', '/'],
  ['en', '/en/'],
  ['ja', '/ja/'],
]) {
  test(`${lang} exposes all primary actions on a short screen and matches visible contact labels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const actions = page.locator('#hero .hero-cta a');
    await expect(actions).toHaveCount(3);
    for (const [width, height] of [
      [375, 667],
      [320, 568],
    ]) {
      await page.setViewportSize({ width, height });
      for (const link of await actions.all()) await expect(link).toBeInViewport({ ratio: 1 });
    }
    const result = await new AxeBuilder({ page })
      .include('#contact')
      .withRules(['link-name', 'label-content-name-mismatch'])
      .analyze();
    expect(result.violations.map(({ id }) => id)).toEqual([]);
  });

  test(`${lang} brings the first new project into view and fits the last card`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    const list = page.locator('#project-list');
    const first = list.locator('[data-project-extra]').first();
    const more = page.locator('.project-more-btn');
    await expect(first).toBeHidden();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(first.locator('h3')).toBeFocused();
    await expect(first.locator('h3')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(first.locator(':focus')).toHaveCount(1);
    const last = list.locator('.project-item').last();
    await last.evaluate((card) =>
      card.scrollIntoView({ block: 'start', inline: 'start', behavior: 'instant' })
    );
    await expect(last.locator('h3')).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        last.evaluate((card) => {
          const parent = card.parentElement;
          if (!parent) return false;
          const gap = parent.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom;
          return Math.abs(gap - parseFloat(getComputedStyle(parent).paddingBottom)) <= 1;
        })
      )
      .toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
  });

  test(`${lang} connects selected topics to career and case evidence`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${path}?topic=infra#projects`);
    const links = page.locator('.role-evidence a:visible');
    for (const role of ['infra', 'security', 'observability', 'automation']) {
      const chip = page.locator(`[data-role-filter="${role}"]`);
      if (role !== 'infra') await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      const evidence = CASE_STUDIES.filter((item) => item.evidence?.topics.includes(role));
      expect(evidence.length).toBeGreaterThan(0);
      await expect(links).toHaveText(evidence.map((item) => item.evidence.labels[lang]));
      for (const item of evidence) {
        const target = item.evidence.career ? `career-${item.sourceId}` : `case-${item.id}`;
        await expect(page.locator(`#${target}`)).toHaveCount(1);
        await expect(page.locator(`.role-evidence a[href="#${target}"]`)).toBeVisible();
      }
    }
    await page.locator('[data-role-filter="automation"]').click();
    await expect(links).toHaveCount(0);
    await page.goBack();
    await expect(links.first()).toBeVisible();
  });
}

test('English card actions cannot cover technology names at tablet widths', async ({ page }) => {
  await page.goto('/en/#projects');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [641, 744, 768, 820, 1023]) {
    await page.setViewportSize({ width, height: 900 });
    const collisions = await page.locator('.project-item:visible').evaluateAll((cards) =>
      cards.flatMap((card) => {
        const tech = card.querySelector('.project-tech');
        if (!tech) return [];
        const text = document.createRange();
        text.selectNodeContents(tech);
        const buttons = [...card.querySelectorAll('.project-links a,.project-links button')].map(
          (el) => el.getBoundingClientRect()
        );
        return [...text.getClientRects()].some((t) =>
          buttons.some(
            (b) => t.top < b.bottom && t.bottom > b.top && t.left < b.right && t.right > b.left
          )
        )
          ? [card.id]
          : [];
      })
    );
    expect(collisions, `overlap at ${width}px`).toEqual([]);
  }
});

test('role links open a case and reveal an earlier career, with keyboard focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?topic=infra#projects');
  const caseLink = page.locator('.role-evidence [data-case-link]:visible').first();
  await caseLink.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(caseLink).toBeFocused();
  const career = page.locator('.role-evidence a[href^="#career-"]:visible').first();
  await career.click();
  const target = await career.getAttribute('href');
  if (!target) throw new Error('Missing career target');
  await expect(page.locator(target)).toBeFocused();
  await expect(page.locator(target)).toBeInViewport();
});
