// @ts-check
const { test, expect } = require('@playwright/test');

test('a copied project link opens the collapsed card on phones and supports browser history', async ({
  page,
  context,
  browser,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en/?source=test');
  await page.locator('.project-more-btn').click();
  const card = page.locator('#project-list [data-project-extra]').first();
  const id = await card.getAttribute('id');
  await card.getByRole('button', { name: /Copy case link/ }).click();
  await expect(card.getByRole('status')).toHaveText('Link copied.');
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toBe(new URL(`/en/#${id}`, page.url()).href);

  const recipient = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await recipient.goto(url);
  const receivedCard = recipient.locator('#project-list [data-project-extra]').first();
  await expect(receivedCard.locator('h3')).toBeFocused();
  await expect(recipient.locator('.project-more-btn')).toHaveAttribute('aria-expanded', 'true');
  await expect(receivedCard).toBeInViewport();
  const title = await receivedCard.locator('h3').boundingBox();
  expect(title.x).toBeGreaterThanOrEqual(0);
  expect(title.x + title.width).toBeLessThanOrEqual(390);
  await recipient.evaluate(() => {
    location.hash = 'projects';
  });
  await recipient.locator('.project-more-btn').click();
  await recipient.goBack();
  await expect(receivedCard.locator('h3')).toBeFocused();
  await expect(receivedCard).toBeVisible();
  await recipient.close();
});

test('provides the selectable project URL if the clipboard is unavailable', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
  );
  await page.goto('/ja/');
  const card = page.locator('#project-list .project-item').first();
  await card.getByRole('button', { name: /事例リンクをコピー/ }).click();
  const field = card.getByRole('textbox');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(
    new URL(`/ja/#${await card.getAttribute('id')}`, page.url()).href
  );
});
