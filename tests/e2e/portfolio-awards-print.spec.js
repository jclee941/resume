// @ts-check
const { test, expect } = require('@playwright/test');

for (const path of ['/', '/en/', '/ja/']) {
  test(`award links and the printed résumé reference work on ${path}`, async ({ page }) => {
    await page.goto(path);
    const links = page.locator('#about .award-project-link');
    await expect(links.first()).toBeVisible();
    for (const link of await links.all()) {
      const target = await link.getAttribute('href');
      if (!target) throw new Error('Award project URL missing');
      await link.focus();
      await link.press('Enter');
      await expect(page.locator(target).locator('h3')).toBeFocused();
    }

    const download = await page.locator('#hero a[download]').getAttribute('href');
    const printed = page.locator('#hero .print-resume-link a');
    await expect(printed).toBeHidden();
    await page.emulateMedia({ media: 'print' });
    await expect(printed).toBeVisible();
    const url = new URL(await printed.innerText());
    expect(url.pathname).toBe(download);
    await expect(printed).toHaveAttribute('href', url.href);
    await expect(page.locator('main button:visible, #lab [role="tab"]:visible')).toHaveCount(0);
  });
}
