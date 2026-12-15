// @ts-check
const { test, expect } = require('@playwright/test');

// A locator click recentres sticky controls and changes the reading position.
// Hit the already-visible link at the coordinates a visitor actually sees.
async function switchFromHeader(page, lang) {
  const link = page.locator(`.lang-link[hreflang="${lang}"]:visible`);
  await expect(link).toBeInViewport();
  const box = await link.boundingBox();
  if (!box) throw new Error('Missing visible language link');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

for (const width of [390, 1440]) {
  test(`switching languages keeps the shared project and the selected demo at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/#projects');
    const card = page.locator('#project-list [data-project-extra]').first();
    const id = await card.getAttribute('id');
    expect(id).toBeTruthy();
    await page.goto(`/#${id}`);
    await expect(card.locator('h3')).toBeFocused();

    await page.locator('.lang-link[hreflang="en"]:visible').click();
    await expect(page).toHaveURL(new RegExp(`/en/#${id}$`));
    await expect(card.locator('h3')).toBeFocused();
    await expect(card).toBeInViewport();

    await page.goto('/en/#lab');
    const vpn = page.getByRole('tab', { name: 'VPN', exact: true });
    await vpn.click();
    await expect(page).toHaveURL(/\/en\/#lab-vpn$/);
    await page.reload();
    await expect(vpn).toHaveAttribute('aria-selected', 'true');
    await vpn.press('ArrowLeft');
    await expect(page).toHaveURL(/#lab-headers$/);
    await page.goBack();
    await expect(vpn).toHaveAttribute('aria-selected', 'true');
    await page.goBack();
    await expect(page.locator('#lab-tab-firewall')).toHaveAttribute('aria-selected', 'true');
    await page.goForward();
    await expect(vpn).toHaveAttribute('aria-selected', 'true');

    await page.locator('.lang-link[hreflang="ja"]:visible').click();
    await expect(page).toHaveURL(/\/ja\/#lab-vpn$/);
    await expect(page.locator('#lab-vpn')).toBeInViewport();
    await expect(page.locator('#lab-tab-vpn')).toHaveAttribute('aria-selected', 'true');
  });
}

test('language switch keeps a scrolled section and falls back for a locale-only target', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
  const english = page.locator('.lang-link[hreflang="en"]:visible');
  await english.hover();
  await expect(english).toHaveAttribute('href', '/en/');
  await page
    .locator('#skills')
    .evaluate((element) => element.scrollIntoView({ behavior: 'instant' }));
  await expect(english).toBeInViewport();
  await switchFromHeader(page, 'en');
  await expect(page).toHaveURL(/\/en\/#skills$/);
  await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
  await expect(page.locator('#skills')).toBeInViewport();

  await page.evaluate(() => {
    const section = document.createElement('section');
    section.id = 'locale-only-case';
    section.textContent = 'Local case study';
    document.querySelector('main').append(section);
    window.location.hash = section.id;
  });
  await expect(page.locator('#locale-only-case')).toBeInViewport();
  await expect(page.locator('.lang-link[hreflang="ko"]:visible')).toHaveAttribute(
    'href',
    '/#locale-only-case'
  );
  await switchFromHeader(page, 'ko');
  await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
  await expect(page).toHaveURL(/\/$/);
});

test('scrolling away from a fragment and going to the top use the new reading position', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?topic=infra#projects');
  await expect(page.locator('html')).toHaveAttribute('data-js-ready', '');
  await page.locator('#skills').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await switchFromHeader(page, 'en');
  await expect(page).toHaveURL(/\/en\/\?topic=infra#skills$/);
  await expect(page.locator('#skills')).toBeInViewport();
  await page.getByRole('button', { name: 'Scroll to top' }).click();
  await expect(page.locator('.nav-logo')).toBeFocused();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(page).toHaveURL(/\/en\/\?topic=infra$/);
  await switchFromHeader(page, 'ja');
  await expect(page).toHaveURL(/\/ja\/\?topic=infra$/);
  await expect(page.locator('#hero h1')).toBeInViewport();
});
