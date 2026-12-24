import {
  applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
  inspectPageForm,
} from './shared-dom.mjs';

/**
 * @param {import('playwright').Page} page
 * @param {string} url
 */
export async function prepareAshbyPage(page, url) {
  const parsed = new URL(url);
  if (!/\/application\/?$/i.test(parsed.pathname)) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/application`;
  }
  await page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1_200);
  if ((await page.locator('input, textarea, select').count()) === 0) {
    const tab = page.locator('a:has-text("Application"), button:has-text("Apply")').first();
    if ((await tab.count()) > 0) {
      await tab.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(1_000);
    }
  }
}

export const ashbyAdapter = {
  preparePage: prepareAshbyPage,
  inspect: inspectPageForm,
  fill: applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
};
