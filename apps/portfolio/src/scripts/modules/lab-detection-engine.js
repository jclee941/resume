/**
 * Pure logic of the detection rule tuning demo: the synthetic authentication events and the
 * bucketed threshold rule. No DOM and no globals, so the rule can be tested on its own.
 * @module lab-detection-engine
 */

/**
 * @typedef {'attack' | 'benign'} Truth
 * @typedef {'detected' | 'missed' | 'false-alert' | 'quiet'} Outcome
 * @typedef {'count' | 'distinct'} Mode
 * @typedef {Object} Settings
 * @property {Mode} mode
 * @property {number} threshold - Failures (count) or distinct users (distinct), 2 to 40.
 * @property {number} window - Bucket width in minutes.
 * @property {boolean} exception - Drop events of the service account before bucketing.
 * @property {boolean} suppression - At most one alert per source per 30 minutes.
 * @typedef {Object} AuthEvent
 * @property {number} minute - Minutes from the start of the hour, fractions allowed.
 * @property {string} user
 * @property {boolean} ok - True for a success, false for a failure.
 * @typedef {Object} Bucket
 * @property {number} start
 * @property {number} end
 * @property {number} failures
 * @property {number} users
 * @property {boolean} fired
 * @typedef {Object} SourceResult
 * @property {string} id
 * @property {Truth} truth
 * @property {Outcome} outcome
 * @property {Bucket[]} buckets
 * @property {number[]} alerts - Minute at which each alert is sent (the end of its bucket).
 * @typedef {Object} Evaluation
 * @property {SourceResult[]} sources
 * @property {{ detected: number, missed: number, falseAlerts: number, alerts: number }} summary
 */

export const WINDOWS = [1, 5, 15, 30, 60];
const SUPPRESSION_MINUTES = 30;
const EXCEPTION_USER = 'svc-batch';

/** @type {Settings} */
export const DEFAULT_SETTINGS = {
  mode: 'count',
  threshold: 10,
  window: 5,
  exception: false,
  suppression: true,
};

/** @type {Record<string, Pick<Settings, 'mode' | 'threshold' | 'window'>>} */
export const PRESETS = {
  default: { mode: 'count', threshold: 10, window: 5 },
  spray: { mode: 'distinct', threshold: 5, window: 15 },
  wide: { mode: 'count', threshold: 10, window: 60 },
};

/** @type {ReadonlyArray<{ id: string, truth: Truth }>} */
export const SOURCES = [
  { id: 'brute', truth: 'attack' },
  { id: 'spray', truth: 'attack' },
  { id: 'slow', truth: 'attack' },
  { id: 'typo', truth: 'benign' },
  { id: 'svc', truth: 'benign' },
  { id: 'nat', truth: 'benign' },
];

/**
 * @param {number} count
 * @param {(index: number) => number} minuteAt
 * @param {(index: number) => string} userAt
 * @returns {AuthEvent[]} failures
 */
function failures(count, minuteAt, userAt) {
  return Array.from({ length: count }, (_, index) => ({
    minute: minuteAt(index),
    user: userAt(index),
    ok: false,
  }));
}

/** @param {number} number */
const padUser = (number) => `user${String(number).padStart(2, '0')}`;

/** @type {Record<string, AuthEvent[]>} */
export const EVENTS = {
  brute: failures(
    40,
    (index) => 12 + index * 0.125,
    () => 'admin'
  ),
  spray: failures(
    20,
    (index) => 5 + index * 2,
    (index) => padUser(index + 1)
  ),
  slow: failures(
    10,
    (index) => 2 + index * 6,
    () => 'backup-admin'
  ),
  typo: [
    ...failures(
      3,
      (index) => 20 + index * 0.2,
      () => 'kim'
    ),
    { minute: 20.8, user: 'kim', ok: true },
  ],
  svc: failures(
    12,
    (index) => index * 5,
    () => EXCEPTION_USER
  ),
  nat: [3, 11, 19, 24, 31, 38, 47, 52].flatMap((minute, index) => [
    { minute, user: padUser(index + 1), ok: false },
    { minute: minute + 0.3, user: padUser(index + 1), ok: true },
  ]),
};

/**
 * @param {AuthEvent[]} events
 * @param {Settings} settings
 * @returns {Bucket[]} one bucket per window that holds at least one counted failure
 */
function bucketize(events, settings) {
  /** @type {Map<number, { failures: number, users: Set<string> }>} */
  const byIndex = new Map();
  events.forEach((event) => {
    if (event.ok || (settings.exception && event.user === EXCEPTION_USER)) return;
    const index = Math.floor(event.minute / settings.window);
    const entry = byIndex.get(index) ?? { failures: 0, users: new Set() };
    entry.failures += 1;
    entry.users.add(event.user);
    byIndex.set(index, entry);
  });
  return [...byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, entry]) => ({
      start: index * settings.window,
      end: (index + 1) * settings.window,
      failures: entry.failures,
      users: entry.users.size,
      fired: (settings.mode === 'count' ? entry.failures : entry.users.size) >= settings.threshold,
    }));
}

/**
 * @param {Bucket[]} buckets
 * @param {boolean} suppression
 * @returns {number[]} alert minutes
 */
function alertsOf(buckets, suppression) {
  /** @type {number[]} */
  const sent = [];
  buckets
    .filter((bucket) => bucket.fired)
    .forEach((bucket) => {
      const last = sent[sent.length - 1];
      if (suppression && last !== undefined && bucket.end - last < SUPPRESSION_MINUTES) return;
      sent.push(bucket.end);
    });
  return sent;
}

/**
 * @param {Truth} truth
 * @param {number} alertCount
 * @returns {Outcome}
 */
function outcomeOf(truth, alertCount) {
  if (truth === 'attack') return alertCount > 0 ? 'detected' : 'missed';
  return alertCount > 0 ? 'false-alert' : 'quiet';
}

/**
 * @param {Settings} settings
 * @returns {Evaluation}
 */
export function evaluate(settings) {
  const sources = SOURCES.map(({ id, truth }) => {
    const buckets = bucketize(EVENTS[id], settings);
    const alerts = alertsOf(buckets, settings.suppression);
    return { id, truth, outcome: outcomeOf(truth, alerts.length), buckets, alerts };
  });
  const count = (/** @type {Outcome} */ outcome) =>
    sources.filter((source) => source.outcome === outcome).length;
  return {
    sources,
    summary: {
      detected: count('detected'),
      missed: count('missed'),
      falseAlerts: count('false-alert'),
      alerts: sources.reduce((total, source) => total + source.alerts.length, 0),
    },
  };
}

/**
 * @param {Settings} settings
 * @returns {string} the name of the preset the settings equal, or an empty string
 */
export function presetOf(settings) {
  const name = Object.keys(PRESETS).find((key) => {
    const preset = PRESETS[key];
    return (
      preset.mode === settings.mode &&
      preset.threshold === settings.threshold &&
      preset.window === settings.window &&
      !settings.exception &&
      settings.suppression
    );
  });
  return name ?? '';
}

/**
 * @param {Settings} settings
 * @returns {string} the SPL search, followed by the throttle settings while suppression is on
 */
export function buildSpl(settings) {
  const field = settings.mode === 'count' ? 'failures' : 'users';
  const lines = [
    `index=auth action=failure${settings.exception ? ` NOT user="${EXCEPTION_USER}"` : ''}`,
    `| bin _time span=${settings.window}m`,
    '| stats count AS failures dc(user) AS users BY _time, src',
    `| where ${field} >= ${settings.threshold}`,
  ];
  if (settings.suppression) {
    lines.push(
      '',
      'alert.suppress = 1',
      'alert.suppress.fields = src',
      `alert.suppress.period = ${SUPPRESSION_MINUTES}m`
    );
  }
  return lines.join('\n');
}
