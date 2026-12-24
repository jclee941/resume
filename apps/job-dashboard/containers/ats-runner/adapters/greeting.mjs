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
export async function prepareGreetingPage(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1_000);
  if ((await page.locator('form input, form textarea').count()) < 2) {
    const applyBtn = page.locator('button:has-text("지원하기"), a:has-text("지원하기")').first();
    if ((await applyBtn.count()) > 0) {
      await applyBtn.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(1_200);
    }
  }
}

export const greetingAdapter = {
  preparePage: prepareGreetingPage,
  inspect: inspectPageForm,
  fill: applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
};
