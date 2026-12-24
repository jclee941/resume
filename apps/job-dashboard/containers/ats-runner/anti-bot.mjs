const IDENTITY_VERIFICATION_PATTERN =
  /본인\s*인증|휴대폰\s*인증|PASS\s*인증|아이핀|i-?PIN|identity verification/i;

/**
 * Detects CAPTCHA / Turnstile / identity verification gates without ever attempting to solve them.
 * @param {import('playwright').Page} page
 * @returns {Promise<{ captchaDetected: boolean; captchaType?: string }>}
 */
export async function detectAntiBotGate(page) {
  try {
    const hit = await page.evaluate(() => {
      const checks = [
        ['recaptcha', 'iframe[src*="recaptcha"], .g-recaptcha, [data-sitekey].g-recaptcha'],
        ['hcaptcha', 'iframe[src*="hcaptcha"], .h-captcha'],
        ['turnstile', 'iframe[src*="challenges.cloudflare.com"], .cf-turnstile'],
        ['arkose', 'iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]'],
      ];
      for (const [kind, selector] of checks) {
        const el = document.querySelector(selector);
        if (!el) continue;
        const style = window.getComputedStyle(el);
        const hidden = style.display === 'none' || style.visibility === 'hidden';
        if (!hidden) return { captchaDetected: true, captchaType: kind };
      }
      const text = (document.body?.innerText || '').slice(0, 4000);
      return { captchaDetected: false, text };
    });

    if (hit.captchaDetected) {
      return { captchaDetected: true, captchaType: hit.captchaType };
    }
    if (hit.text && IDENTITY_VERIFICATION_PATTERN.test(hit.text)) {
      return { captchaDetected: true, captchaType: 'identity_verification' };
    }
    return { captchaDetected: false };
  } catch {
    return { captchaDetected: false };
  }
}
