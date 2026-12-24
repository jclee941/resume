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
export async function prepareGreenhousePage(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1_000);
  const applyButton = page
    .locator('a[href*="#app"], button:has-text("Apply"), a:has-text("Apply for this job")')
    .first();
  if ((await page.locator('#application_form, form[action*="applications"]').count()) === 0) {
    if ((await applyButton.count()) > 0) {
      await applyButton.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(800);
    }
  }
}

export const greenhouseAdapter = {
  preparePage: prepareGreenhousePage,
  inspect: inspectPageForm,
  fill: applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
};
