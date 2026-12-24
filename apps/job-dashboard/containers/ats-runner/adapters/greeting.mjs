import {
  applyPlannedAnswers,
  detectConfirmation,
  findMissingRequiredInputs,
  inspectPageForm,
} from './shared-dom.mjs';

const GREETING_INPUT_SELECTOR =
  'form input, form textarea, input[type="email"], input[type="tel"], input[type="text"], textarea';

/**
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isApplyPath(rawUrl) {
  try {
    return /\/apply\/?$/i.test(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

/**
 * @param {import('playwright').Page} page
 * @param {string} url
 */
export async function prepareGreetingPage(page, url) {
  const parsed = new URL(url);
  if (/\/o\/\d+\/?$/i.test(parsed.pathname) && !/\/apply\/?$/i.test(parsed.pathname)) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/apply`;
  }
  await page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (typeof page.waitForSelector === 'function') {
    await page.waitForSelector(GREETING_INPUT_SELECTOR, { timeout: 6_000 }).catch(() => {});
  } else {
    await page.waitForTimeout(1_000);
  }
  const currentUrl = typeof page.url === 'function' ? page.url() : parsed.toString();
  if ((await page.locator(GREETING_INPUT_SELECTOR).count()) < 2 && !isApplyPath(currentUrl)) {
    const applyBtn = page
      .locator(
        'a[href*="/apply"]:visible, button:has-text("지원하기"):visible, a:has-text("지원하기"):visible'
      )
      .first();
    if ((await applyBtn.count()) > 0) {
      await applyBtn.click({ timeout: 5_000 }).catch(() => {});
      if (typeof page.waitForSelector === 'function') {
        await page.waitForSelector(GREETING_INPUT_SELECTOR, { timeout: 5_000 }).catch(() => {});
      } else {
        await page.waitForTimeout(1_200);
      }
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
