import { SLACK_MAX_LENGTH } from './constants.js';

const TELEGRAM_HTML_TAG_RE =
  /<\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|a|tg-spoiler|blockquote)(?:\s[^>]*)?>/i;
const VALID_SLACK_TOKEN_RE = /<(?:https?:\/\/|mailto:|#[A-Z0-9]+|@[A-Z0-9]+|![a-z]+)[^<>]*>/g;

/**
 * @param {string} value
 * @returns {string}
 */
function decodeBasicHtmlEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * @param {string | number | null | undefined} text
 * @returns {string}
 */
export function escapeSlackMrkdwn(text) {
  if (text == null) return '';
  const str = String(text);
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * @param {string} url
 * @param {string} label
 * @returns {string}
 */
export function formatSlackLink(url, label) {
  const rawUrl = String(url ?? '').trim();
  const safeLabel = escapeSlackMrkdwn(label);
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return safeLabel;
  }
  if (
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'https:' &&
    parsed.protocol !== 'mailto:'
  ) {
    return safeLabel;
  }
  const safeUrl = escapeSlackMrkdwn(rawUrl.replace(/\|/g, '%7C'));
  return `<${safeUrl}|${safeLabel || safeUrl}>`;
}

/**
 * Convert legacy Telegram HTML tags (e.g. from in-flight queue payloads during rollout)
 * into Slack mrkdwn.
 * @param {string} text
 * @returns {string}
 */
function convertLegacyHtmlToSlackMrkdwn(text) {
  let converted = text;

  converted = converted.replace(
    /<a\s+href=(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
    (_match, dqHref, sqHref, rawLabel) => {
      const href = decodeBasicHtmlEntities(dqHref ?? sqHref ?? '').trim();
      const label = decodeBasicHtmlEntities(rawLabel.replace(/<[^>]+>/g, ''));
      return formatSlackLink(href, label);
    }
  );

  converted = converted
    .replace(/<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre>/gi, (_m, inner) => `\`\`\`${inner}\`\`\``)
    .replace(/<code(?:\s[^>]*)?>([\s\S]*?)<\/code>/gi, (_m, inner) => `\`${inner}\``)
    .replace(/<(?:b|strong)(?:\s[^>]*)?>([\s\S]*?)<\/(?:b|strong)>/gi, (_m, inner) => `*${inner}*`)
    .replace(/<(?:i|em)(?:\s[^>]*)?>([\s\S]*?)<\/(?:i|em)>/gi, (_m, inner) => `_${inner}_`)
    .replace(
      /<(?:s|strike|del)(?:\s[^>]*)?>([\s\S]*?)<\/(?:s|strike|del)>/gi,
      (_m, inner) => `~${inner}~`
    )
    .replace(/<\/?(?:u|ins|tg-spoiler|blockquote)(?:\s[^>]*)?>/gi, '');

  return converted.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/gi, "'");
}

/**
 * @param {string} segment
 * @returns {string}
 */
function escapePlainSegment(segment) {
  return segment
    .replace(/&(?!amp;|lt;|gt;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Escape raw &, <, > outside valid Slack link/mention tokens without double-escaping.
 * @param {string} text
 * @returns {string}
 */
function escapeNonTokenAnglesAndAmpersands(text) {
  let result = '';
  let lastIndex = 0;
  for (const match of text.matchAll(VALID_SLACK_TOKEN_RE)) {
    const start = match.index ?? 0;
    result += escapePlainSegment(text.slice(lastIndex, start));
    result += match[0].replace(/&(?!amp;|lt;|gt;)/g, '&amp;');
    lastIndex = start + match[0].length;
  }
  result += escapePlainSegment(text.slice(lastIndex));
  return result;
}

/**
 * @param {string | number | boolean | (Record<string, unknown> & { text?: unknown }) | null | undefined} message
 * @returns {string}
 */
export function formatSlackText(message) {
  let text;

  if (typeof message === 'string') {
    text = message;
  } else if (message && typeof message === 'object') {
    if (typeof message.text === 'string') {
      text = message.text;
    } else {
      try {
        text = JSON.stringify(message, null, 2);
      } catch {
        text = String(message);
      }
    }
  } else {
    text = String(message ?? '');
  }

  if (TELEGRAM_HTML_TAG_RE.test(text)) {
    text = convertLegacyHtmlToSlackMrkdwn(text);
  }

  text = escapeNonTokenAnglesAndAmpersands(text);

  if (text.length > SLACK_MAX_LENGTH) {
    text = `${text.slice(0, SLACK_MAX_LENGTH - 20)}\n\n[...truncated]`;
  }

  return text;
}

/**
 * @param {Record<string, unknown> | null | undefined} data
 * @returns {Record<string, unknown> | null | undefined}
 */
export function sanitizeData(data) {
  if (!data || typeof data !== 'object') return data;

  const sensitiveFields = ['password', 'token', 'cookie', 'secret', 'key', 'auth'];
  const sanitized = { ...data };

  for (const field of sensitiveFields) {
    if (field in sanitized) {
      sanitized[field] = '[REDACTED]';
    }
  }

  return sanitized;
}

/**
 * @param {Record<string, { sent?: boolean } | null | undefined>} results
 * @returns {'failed' | 'partial' | 'success'}
 */
export function determineStatus(results) {
  const values = Object.values(results);
  if (values.length === 0) return 'failed';

  const allSuccess = values.every((result) => result?.sent);
  const someSuccess = values.some((result) => result?.sent);

  if (allSuccess) return 'success';
  if (someSuccess) return 'partial';
  return 'failed';
}
