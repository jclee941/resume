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
export async function prepareLeverPage(page, url) {
  const parsed = new URL(url);
  if (!/\/apply\/?$/i.test(parsed.pathname)) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/apply`;
  }
  await page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1_000);
}

export const leverAdapter = {
  preparePage: prepareLeverPage,
  inspect: inspectPageForm,
  fill: applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
};
