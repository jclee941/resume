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
export async function prepareGenericPage(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1_000);
}

export const genericFormAdapter = {
  preparePage: prepareGenericPage,
  inspect: inspectPageForm,
  fill: applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
};
