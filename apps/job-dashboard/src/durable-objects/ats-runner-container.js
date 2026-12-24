import { Container } from '@cloudflare/containers';

/**
 * @typedef {{
 *   IPROYAL_PROXY_URL?: string;
 *   IPROYAL_USERNAME?: string;
 *   IPROYAL_PASSWORD?: string;
 *   ATS_RUNNER_TOKEN?: string;
 *   [key: string]: unknown;
 * }} AtsRunnerEnv
 */

/**
 * Cloudflare Container running Playwright + IPRoyal sticky KR residential proxy
 * for external ATS boards (Greenhouse, Lever, Ashby, GreetingHR) and JobKorea custom forms.
 */
export class AtsRunnerContainer extends Container {
  defaultPort = 8080;
  pingEndpoint = 'localhost/healthz';
  sleepAfter = '5m';
  enableInternet = true;

  /**
   * @param {ConstructorParameters<typeof Container>[0]} ctx
   * @param {AtsRunnerEnv} env
   */
  constructor(ctx, env) {
    super(ctx, env);
    /** @type {Record<string, string>} */
    const vars = {};
    for (const key of [
      'IPROYAL_PROXY_URL',
      'IPROYAL_USERNAME',
      'IPROYAL_PASSWORD',
      'ATS_RUNNER_TOKEN',
    ]) {
      const value = env?.[key];
      if (typeof value === 'string' && value.trim()) {
        vars[key] = value.trim();
      }
    }
    this.envVars = vars;
  }
}
