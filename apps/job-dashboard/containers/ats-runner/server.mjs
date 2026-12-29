import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { chromium } from 'playwright';
import { detectAntiBotGate } from './anti-bot.mjs';
import { buildIproyalProxy, isProxyConfigured } from './proxy-config.mjs';
import { ashbyAdapter } from './adapters/ashby.mjs';
import { genericFormAdapter } from './adapters/generic-form.mjs';
import { greenhouseAdapter } from './adapters/greenhouse.mjs';
import { greetingAdapter } from './adapters/greeting.mjs';
import { leverAdapter } from './adapters/lever.mjs';

const PORT = Number(process.env.PORT || 8080);
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const BROWSER_OP_TIMEOUT_MS = 120_000;
const BROWSER_CLOSE_TIMEOUT_MS = 5_000;
const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ADAPTERS = {
  greenhouse: greenhouseAdapter,
  lever: leverAdapter,
  ashby: ashbyAdapter,
  greeting: greetingAdapter,
  jobkorea: genericFormAdapter,
};

const PLATFORM_ALLOWED_HOSTS = {
  greenhouse: ['greenhouse.io', 'coupang.jobs'],
  lever: ['lever.co'],
  ashby: ['ashbyhq.com'],
  greeting: ['greetinghr.com'],
  jobkorea: ['jobkorea.co.kr'],
};

class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** @type {Promise<unknown>} */
let containerSlotChain = Promise.resolve();

/**
 * Serializes Playwright browser launches inside a single standard-1 container to prevent OOM.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withContainerSlot(fn) {
  const run = containerSlotChain.then(fn, fn);
  containerSlotChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeTokenEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Fail-closed Bearer token check unless explicitly opted out outside production.
 * @param {import('node:http').IncomingMessage} req
 * @returns {{ ok: true } | { ok: false; status: number; error: string }}
 */
function checkAuth(req) {
  const expected = process.env.ATS_RUNNER_TOKEN?.trim();
  if (!expected) {
    if (
      process.env.ATS_RUNNER_ALLOW_UNAUTHENTICATED === 'true' &&
      process.env.NODE_ENV !== 'production'
    ) {
      return { ok: true };
    }
    return { ok: false, status: 503, error: 'ATS_RUNNER_TOKEN is not configured' };
  }
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  if (!safeTokenEqual(header.slice(7).trim(), expected)) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true };
}

/**
 * @param {string} rawHostname
 * @returns {boolean}
 */
function isBlockedHost(rawHostname) {
  const hostname = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (hostname.includes(':')) {
    if (hostname === '::1' || hostname === '::') return true;
    if (/^(?:fc|fd|fe[89ab]|::ffff:)/i.test(hostname)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {string} platform
 * @param {string} hostname
 * @returns {boolean}
 */
function isHostAllowedForPlatform(platform, hostname) {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized || isBlockedHost(normalized)) return false;
  const allowedDomains = PLATFORM_ALLOWED_HOSTS[platform];
  if (!allowedDomains) return false;
  return allowedDomains.some(
    (domain) => normalized === domain || normalized.endsWith(`.${domain}`)
  );
}

/**
 * @param {string} platform
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function validatePlatformUrl(platform, rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  return isHostAllowedForPlatform(platform, parsed.hostname) ? parsed.toString() : null;
}

/**
 * Restricts cookies injected into Playwright to the target platform's allowlisted domains.
 * @param {string} platform
 * @param {unknown} rawCookies
 * @returns {Array<Record<string, unknown>>}
 */
function filterPlatformCookies(platform, rawCookies) {
  if (!Array.isArray(rawCookies)) return [];
  return rawCookies.filter((cookie) => {
    if (!cookie || typeof cookie !== 'object') return false;
    const rawDomain =
      typeof cookie.domain === 'string' && cookie.domain.trim()
        ? cookie.domain.trim().replace(/^\./, '')
        : '';
    if (rawDomain) return isHostAllowedForPlatform(platform, rawDomain);
    if (typeof cookie.url === 'string' && cookie.url.trim()) {
      return validatePlatformUrl(platform, cookie.url) !== null;
    }
    return false;
  });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, 'Request payload exceeds maximum allowed size');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return /** @type {Record<string, unknown>} */ (parsed);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

/**
 * @param {string} platform
 * @param {import('playwright').Page} page
 * @param {{ getBlockedOffAllowlistUrl(): string | null; proxyUsed: boolean }} navState
 * @param {{ ignoreNonHttp?: boolean }} [options]
 * @returns {string | null}
 */
function getOffAllowlistUrl(platform, page, navState, { ignoreNonHttp = false } = {}) {
  const blockedUrl = navState.getBlockedOffAllowlistUrl();
  if (blockedUrl) return blockedUrl;
  const current = page.url();
  if (ignoreNonHttp && !/^https?:\/\//i.test(current)) return null;
  return validatePlatformUrl(platform, current) ? null : current;
}

/**
 * Closes a Playwright browser within a bounded timeout and SIGKILLs a hung Chromium child
 * so a frozen CDP session can never permanently wedge `withContainerSlot`.
 * @param {import('playwright').Browser} browser
 * @returns {Promise<void>}
 */
async function forceCloseBrowser(browser) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let closeTimer;
  try {
    await Promise.race([
      browser.close().catch(() => {}),
      new Promise((resolve) => {
        closeTimer = setTimeout(() => {
          try {
            const proc =
              typeof (/** @type {any} */ (browser).process) === 'function'
                ? /** @type {any} */ (browser).process()
                : null;
            if (proc && typeof proc.kill === 'function') proc.kill('SIGKILL');
          } catch {
            // best-effort process kill
          }
          resolve(undefined);
        }, BROWSER_CLOSE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(closeTimer);
  }
}

/**
 * @param {string} platform
 * @param {string} sessionId
 * @param {unknown} cookies
 * @param {(page: import('playwright').Page, navState: { getBlockedOffAllowlistUrl(): string | null; proxyUsed: boolean; isAborted(): boolean }) => Promise<Record<string, unknown>>} fn
 * @param {{ isAborted?: () => boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function withBrowserPage(platform, sessionId, cookies, fn, options = {}) {
  const isAborted = options.isAborted ?? (() => false);
  return withContainerSlot(async () => {
    if (isAborted()) {
      throw new HttpError(499, 'Client disconnected before ATS browser launch');
    }
    const proxy = buildIproyalProxy(process.env, sessionId);
    const proxyUsed = Boolean(proxy);
    const browser = await chromium.launch({
      headless: true,
      args: ['--disable-dev-shm-usage'],
      ...(proxy ? { proxy } : {}),
    });
    try {
      const context = await browser.newContext({
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
        userAgent: DEFAULT_UA,
        viewport: { width: 1280, height: 900 },
      });
      const safeCookies = filterPlatformCookies(platform, cookies);
      if (safeCookies.length > 0) {
        await context.addCookies(/** @type {any} */ (safeCookies));
      }
      const page = await context.newPage();
      context.on('page', (popup) => {
        popup.close().catch(() => {});
      });
      /** @type {string | null} */
      let blockedOffAllowlistUrl = null;
      page.on('dialog', (dialog) => {
        dialog.dismiss().catch(() => {});
      });
      await context.route('**/*', (route) => {
        const request = route.request();
        const type = request.resourceType();
        if (type === 'media' || type === 'font') {
          return route.abort();
        }
        const rawUrl = request.url();
        let parsed;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return route.abort();
        }
        if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
          return request.isNavigationRequest() ? route.abort() : route.continue();
        }
        const isMainFrameNav =
          request.isNavigationRequest() && request.frame() === page.mainFrame();
        if (
          parsed.protocol !== 'https:' ||
          (parsed.port && parsed.port !== '443') ||
          isBlockedHost(parsed.hostname) ||
          (isMainFrameNav && !isHostAllowedForPlatform(platform, parsed.hostname))
        ) {
          if (isMainFrameNav) {
            blockedOffAllowlistUrl = rawUrl;
          }
          return route.abort();
        }
        return route.continue();
      });
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let opTimer;
      try {
        const timeoutPromise = new Promise((_resolve, reject) => {
          opTimer = setTimeout(() => {
            void forceCloseBrowser(browser);
            reject(
              new HttpError(504, `ATS browser operation timed out after ${BROWSER_OP_TIMEOUT_MS}ms`)
            );
          }, BROWSER_OP_TIMEOUT_MS);
        });
        return await Promise.race([
          fn(page, {
            getBlockedOffAllowlistUrl: () => blockedOffAllowlistUrl,
            proxyUsed,
            isAborted,
          }),
          timeoutPromise,
        ]);
      } finally {
        clearTimeout(opTimer);
      }
    } finally {
      await forceCloseBrowser(browser);
    }
  });
}

/**
 * @param {Record<string, unknown>} body
 * @param {{ isAborted?: () => boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function handleInspectForm(body, options = {}) {
  const platform = String(body.platform || '')
    .trim()
    .toLowerCase();
  const adapter = ADAPTERS[platform];
  if (!adapter)
    return { status: 400, payload: { ok: false, error: `Unsupported platform: ${platform}` } };

  const targetUrl = validatePlatformUrl(platform, body.url);
  if (!targetUrl) {
    return {
      status: 400,
      payload: { ok: false, error: `Invalid or disallowed URL for ${platform}` },
    };
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : 'inspect0';
  const result = await withBrowserPage(
    platform,
    sessionId,
    body.cookies,
    async (page, navState) => {
      try {
        await adapter.preparePage(page, targetUrl);
      } catch (error) {
        const offUrl = getOffAllowlistUrl(platform, page, navState, { ignoreNonHttp: true });
        if (offUrl) {
          return {
            ok: true,
            captchaDetected: false,
            alreadyApplied: false,
            closed: false,
            loginRequired: false,
            requiresBrowserAutomation: true,
            redirectedOffAllowlist: true,
            finalUrl: offUrl,
            proxyUsed: navState.proxyUsed,
            error: 'Redirected outside allowlisted ATS host — manual review required',
          };
        }
        throw error;
      }
      const offUrl = getOffAllowlistUrl(platform, page, navState);
      if (offUrl) {
        return {
          ok: true,
          captchaDetected: false,
          alreadyApplied: false,
          closed: false,
          loginRequired: false,
          requiresBrowserAutomation: true,
          redirectedOffAllowlist: true,
          finalUrl: offUrl,
          proxyUsed: navState.proxyUsed,
          error: 'Redirected outside allowlisted ATS host — manual review required',
        };
      }
      const gate = await detectAntiBotGate(page);
      if (gate.captchaDetected) {
        return {
          ok: true,
          captchaDetected: true,
          captchaType: gate.captchaType,
          finalUrl: page.url(),
          proxyUsed: navState.proxyUsed,
        };
      }
      const formSchema = await adapter.inspect(page);
      return {
        ok: true,
        captchaDetected: false,
        alreadyApplied: formSchema.alreadyApplied,
        closed: formSchema.closed,
        loginRequired: formSchema.loginRequired,
        formSchema,
        proxyUsed: navState.proxyUsed,
      };
    },
    options
  );

  return { status: 200, payload: result };
}

/**
 * @param {Record<string, unknown>} body
 * @param {{ isAborted?: () => boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function handleSubmit(body, options = {}) {
  const platform = String(body.platform || '')
    .trim()
    .toLowerCase();
  const adapter = ADAPTERS[platform];
  if (!adapter)
    return { status: 400, payload: { success: false, error: `Unsupported platform: ${platform}` } };

  const targetUrl = validatePlatformUrl(platform, body.url);
  if (!targetUrl) {
    return {
      status: 400,
      payload: { success: false, error: `Invalid or disallowed URL for ${platform}` },
    };
  }

  const dryRun = body.dryRun !== false;
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : 'submit0';
  const fillPlan =
    body.fillPlan && typeof body.fillPlan === 'object'
      ? /** @type {{ answers?: Array<Record<string, unknown>> }} */ (body.fillPlan)
      : { answers: [] };
  const resumeFile =
    body.resumeFile && typeof body.resumeFile === 'object'
      ? /** @type {{ filename?: string; base64?: string }} */ (body.resumeFile)
      : null;

  /** @type {string | null} */
  let tempDir = null;
  /** @type {string | null} */
  let resumeFilePath = null;

  try {
    if (resumeFile?.base64 && resumeFile?.filename) {
      tempDir = await mkdtemp(path.join(tmpdir(), 'ats-resume-'));
      const safeName =
        path.basename(resumeFile.filename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'resume.pdf';
      resumeFilePath = path.join(tempDir, safeName);
      await writeFile(resumeFilePath, Buffer.from(resumeFile.base64, 'base64'));
    }

    const result = await withBrowserPage(
      platform,
      sessionId,
      body.cookies,
      async (page, navState) => {
        try {
          await adapter.preparePage(page, targetUrl);
        } catch (error) {
          const offUrl = getOffAllowlistUrl(platform, page, navState, { ignoreNonHttp: true });
          if (offUrl) {
            return {
              success: false,
              requiresBrowserAutomation: true,
              redirectedOffAllowlist: true,
              networkWrite: false,
              finalUrl: offUrl,
              error: 'Redirected outside allowlisted ATS host — manual review required',
            };
          }
          throw error;
        }
        const offUrl = getOffAllowlistUrl(platform, page, navState);
        if (offUrl) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            redirectedOffAllowlist: true,
            networkWrite: false,
            finalUrl: offUrl,
            error: 'Redirected outside allowlisted ATS host — manual review required',
          };
        }
        const initialGate = await detectAntiBotGate(page);
        if (initialGate.captchaDetected) {
          return {
            success: false,
            captchaDetected: true,
            captchaType: initialGate.captchaType,
            requiresBrowserAutomation: true,
            networkWrite: false,
            finalUrl: page.url(),
            error: `Anti-bot challenge detected (${initialGate.captchaType})`,
          };
        }

        const formSchema = await adapter.inspect(page);
        if (formSchema.alreadyApplied) {
          return {
            success: false,
            alreadyApplied: true,
            status: 'already_applied',
            networkWrite: false,
            finalUrl: formSchema.finalUrl,
          };
        }
        if (formSchema.closed) {
          return {
            success: false,
            skipped: true,
            status: 'skipped',
            networkWrite: false,
            finalUrl: formSchema.finalUrl,
            error: 'Posting is closed',
          };
        }
        if (formSchema.loginRequired) {
          return {
            success: false,
            loginRequired: true,
            requiresBrowserAutomation: true,
            networkWrite: false,
            finalUrl: formSchema.finalUrl,
            error: 'Login is required before filling the application form',
          };
        }

        const preFillOffUrl = getOffAllowlistUrl(platform, page, navState);
        if (preFillOffUrl) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            redirectedOffAllowlist: true,
            networkWrite: false,
            finalUrl: preFillOffUrl,
            error: 'Redirected outside allowlisted ATS host before form fill',
          };
        }

        const fillOutcome = await adapter.fill(
          page,
          fillPlan.answers || [],
          resumeFilePath,
          formSchema
        );
        const postFillGate = await detectAntiBotGate(page);
        if (postFillGate.captchaDetected) {
          return {
            success: false,
            captchaDetected: true,
            captchaType: postFillGate.captchaType,
            requiresBrowserAutomation: true,
            networkWrite: false,
            filledFieldsCount: fillOutcome.filledFieldsCount,
            finalUrl: page.url(),
            error: `Anti-bot challenge detected after filling form (${postFillGate.captchaType})`,
          };
        }

        let submitSelector = formSchema.submitSelector;
        if (!submitSelector && !dryRun) {
          const refreshed = await adapter.inspect(page);
          submitSelector = refreshed.submitSelector;
        }

        const missingRequired = await adapter.findMissingRequiredInputs(page);
        if (dryRun) {
          return {
            success: true,
            dryRun: true,
            networkWrite: false,
            filledFieldsCount: fillOutcome.filledFieldsCount,
            fileUploaded: fillOutcome.fileUploaded,
            missingRequired,
            submitButtonFound: Boolean(submitSelector),
            fillErrors: fillOutcome.errors,
            finalUrl: page.url(),
          };
        }

        if (missingRequired.length > 0) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            networkWrite: false,
            missingRequired,
            filledFieldsCount: fillOutcome.filledFieldsCount,
            finalUrl: page.url(),
            error: `Required fields remain empty: ${missingRequired.join(', ')}`,
          };
        }
        if (!submitSelector) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            networkWrite: false,
            filledFieldsCount: fillOutcome.filledFieldsCount,
            finalUrl: page.url(),
            error: 'Submit button not found on ATS form',
          };
        }
        const preSubmitOffUrl = getOffAllowlistUrl(platform, page, navState);
        if (preSubmitOffUrl) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            redirectedOffAllowlist: true,
            networkWrite: false,
            finalUrl: preSubmitOffUrl,
            error: 'Redirected outside allowlisted ATS host before submit click',
          };
        }

        if (navState.isAborted()) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            networkWrite: false,
            filledFieldsCount: fillOutcome.filledFieldsCount,
            finalUrl: page.url(),
            error: 'Client disconnected before submit click',
          };
        }

        await page.locator(submitSelector).first().click({ timeout: 10_000 });
        await page.waitForTimeout(3_000);
        const postSubmitGate = await detectAntiBotGate(page);
        if (postSubmitGate.captchaDetected) {
          return {
            success: false,
            captchaDetected: true,
            captchaType: postSubmitGate.captchaType,
            requiresBrowserAutomation: true,
            networkWrite: true,
            finalUrl: page.url(),
            error: `Challenge appeared after clicking submit (${postSubmitGate.captchaType})`,
          };
        }

        const confirmation = await adapter.detectConfirmation(page);
        if (!confirmation.confirmed) {
          return {
            success: false,
            requiresBrowserAutomation: true,
            networkWrite: true,
            finalUrl: page.url(),
            error: 'Submission confirmation was not detected after clicking submit',
          };
        }

        return {
          success: true,
          confirmed: true,
          networkWrite: true,
          finalUrl: page.url(),
          confirmationText: confirmation.confirmationText,
          filledFieldsCount: fillOutcome.filledFieldsCount,
          fileUploaded: fillOutcome.fileUploaded,
        };
      },
      options
    );

    return { status: 200, payload: result };
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/healthz') {
    sendJson(res, 200, { ok: true, proxyConfigured: isProxyConfigured(process.env) });
    return;
  }

  const auth = checkAuth(req);
  if (!auth.ok) {
    sendJson(res, auth.status, { ok: false, error: auth.error });
    return;
  }

  let clientAborted = false;
  req.on('aborted', () => {
    clientAborted = true;
  });
  res.on('close', () => {
    if (!res.writableEnded) clientAborted = true;
  });
  const isAborted = () => clientAborted || res.destroyed;

  try {
    if (req.method === 'POST' && url.pathname === '/ats/inspect-form') {
      const body = await readJsonBody(req);
      const { status, payload } = await handleInspectForm(body, { isAborted });
      if (!isAborted()) sendJson(res, status, payload);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/ats/submit') {
      const body = await readJsonBody(req);
      const { status, payload } = await handleSubmit(body, { isAborted });
      if (!isAborted()) sendJson(res, status, payload);
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    if (isAborted()) return;
    if (error instanceof HttpError) {
      sendJson(res, error.status, { ok: false, error: error.message });
      return;
    }
    console.error(
      '[ats-runner] request error:',
      error instanceof Error ? error.message : String(error)
    );
    sendJson(res, 500, {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `[ats-runner] listening on :${PORT} (proxyConfigured=${isProxyConfigured(process.env)})`
  );
});
