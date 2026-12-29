/**
 * @param {string} pathname
 * @param {string} [_language]
 * @returns {string}
 */
function getPortfolioTargetPath(pathname, _language) {
  // Non-canonical aliases (/ko, /ko/, /en, /ja) are preserved so the portfolio
  // worker emits a 301 redirect to their canonical trailing-slash URL.
  // Root '/' always serves Korean canonical content without Accept-Language redirects.
  return pathname;
}

export { getPortfolioTargetPath };
