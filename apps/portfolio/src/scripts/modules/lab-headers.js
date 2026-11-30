/**
 * Binds the `#lab-headers` demo panel rendered by lib/cards/lab-headers.js: two HEAD requests for
 * this page on a press, then one result row per check. Text comes from the server-rendered DOM.
 * @module lab-headers
 */

import {
  enableLabControls,
  fillLabText,
  labElement,
  setLabSentence,
  setLabVerdict,
} from './lab-shared.js';
import { evaluateChecks, normalizeHeaders, parseRetryAfter } from './lab-headers-engine.js';

/** @typedef {import('./lab-headers-engine.js').HeaderMap} HeaderMap */
/** @typedef {import('./lab-headers-engine.js').HeaderVerdict} HeaderVerdict */
/** @typedef {import('./lab-shared.js').LabVerdictKind} LabVerdictKind */
/** @typedef {(input: string, init: RequestInit) => Promise<Response>} FetchFn */
/** @typedef {{ status: number, ok: boolean, headers: HeaderMap, retryAfter: string | null }} HeadResponse */
/** @typedef {{ fetchFn?: FetchFn, now?: () => number }} HeadersDemoOptions */

const DEADLINE_MS = 8000;

/** @type {Record<HeaderVerdict, LabVerdictKind>} */
const VERDICT_KIND = { ok: 'allow', weak: 'warn', missing: 'deny' };

/** A failure with a cause the page can name: `network`, `deadline`, or `status` with the code. */
class CheckError extends Error {
  /**
   * @param {'network' | 'deadline' | 'status'} kind
   * @param {string} [detail]
   */
  constructor(kind, detail = '') {
    super(kind);
    this.kind = kind;
    this.detail = detail;
  }
}

/**
 * @param {FetchFn} fetchFn
 * @param {Promise<never>} aborted - Rejects when the deadline passes.
 * @param {AbortSignal} signal
 * @returns {Promise<HeadResponse>}
 */
async function requestHead(fetchFn, aborted, signal) {
  const send = fetchFn(location.pathname, { method: 'HEAD', cache: 'no-store', signal });
  const response = await Promise.race([send, aborted]).catch((error) => {
    throw error instanceof CheckError ? error : new CheckError('network');
  });
  /** @type {Array<[string, string]>} */
  const entries = [];
  response.headers.forEach((value, name) => entries.push([name, value]));
  return {
    status: response.status,
    ok: response.ok,
    headers: normalizeHeaders(entries),
    retryAfter: response.headers.get('retry-after'),
  };
}

/**
 * @param {HeadersDemoOptions} [options]
 * @returns {void}
 */
export function initLabHeaders(options = {}) {
  const panel = document.getElementById('lab-headers');
  if (!panel) return;
  const root = labElement(panel, '[data-lab-headers]');
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const runButton = labElement(root, 'button[data-action="run"]');
  const rawButton = labElement(root, 'button[data-action="raw"]');
  const rawRegion = labElement(root, '[data-open]');
  const rawList = labElement(root, '[data-raw-list]');
  const message = labElement(root, '[data-message]');
  const results = labElement(root, '[data-results]');
  const time = labElement(root, '[data-checked-at]');

  let busy = false;
  /** @param {string} name */
  const text = (name) => root.getAttribute(`data-${name}`) ?? '';
  /** @param {string} state */
  const setState = (state) => {
    root.setAttribute('data-state', state);
    root.setAttribute('aria-busy', String(state === 'checking'));
    runButton.setAttribute('aria-disabled', String(state === 'checking'));
  };
  const markEarlier = () => {
    if (root.hasAttribute('data-has-result')) results.setAttribute('data-stale', 'true');
  };

  /**
   * @param {HeadResponse} first
   * @param {HeadResponse} second
   */
  const showResults = (first, second) => {
    evaluateChecks(first.headers, second.headers).forEach((check) => {
      const row = labElement(root, `[data-check="${check.id}"]`);
      row.setAttribute('data-verdict', check.verdict);
      labElement(row, '[data-observed]').textContent = check.observed;
      setLabVerdict(
        labElement(row, '.lab-verdict'),
        VERDICT_KIND[check.verdict],
        text(`label-${check.verdict}`)
      );
    });
    const checkedAt = new Date(now());
    time.setAttribute('datetime', checkedAt.toISOString());
    time.textContent = checkedAt.toLocaleString(document.documentElement.lang || undefined);
    rawList.textContent = '';
    Object.entries(first.headers).forEach(([name, value]) => {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      rawList.append(term, detail);
    });
    rawButton.removeAttribute('disabled');
    root.setAttribute('data-has-result', 'true');
    results.removeAttribute('data-stale');
    message.textContent = '';
    setState('checked');
  };

  /** @param {HeadResponse} response */
  const showLimited = (response) => {
    const wait = parseRetryAfter(response.retryAfter, now());
    setLabSentence(
      message,
      wait === null ? text('msg-limited-unknown') : fillLabText(text('msg-limited'), { n: wait })
    );
    markEarlier();
    setState('limited');
  };

  /** @param {unknown} error */
  const showFailed = (error) => {
    const failure = error instanceof CheckError ? error : new CheckError('network');
    const key = `msg-failed-${failure.kind}`;
    setLabSentence(message, fillLabText(text(key), { n: failure.detail }));
    markEarlier();
    setState('failed');
  };

  const run = async () => {
    if (busy) return;
    busy = true;
    setState('checking');
    message.textContent = '';
    const controller = new AbortController();
    const aborted = /** @type {Promise<never>} */ (
      new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new CheckError('deadline')));
      })
    );
    const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
    try {
      const responses = [];
      for (let index = 0; index < 2; index += 1) {
        const response = await requestHead(fetchFn, aborted, controller.signal);
        if (response.status === 429) return showLimited(response);
        if (!response.ok) throw new CheckError('status', String(response.status));
        responses.push(response);
      }
      showResults(responses[0], responses[1]);
    } catch (error) {
      showFailed(error);
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  };

  runButton.addEventListener('click', run);
  rawButton.addEventListener('click', () => {
    const open = rawButton.getAttribute('aria-expanded') !== 'true';
    rawButton.setAttribute('aria-expanded', String(open));
    rawRegion.setAttribute('data-open', String(open));
  });
  enableLabControls(panel);
  rawButton.setAttribute('disabled', '');
}
