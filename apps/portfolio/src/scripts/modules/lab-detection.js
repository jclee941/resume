/**
 * Binds the `#lab-detection` demo panel rendered by lib/cards/lab-detection.js. The rows, labels
 * and sentence template come from the server markup; this module draws the timeline marks and
 * recomputes the outcome of every source whenever a control changes.
 * @module lab-detection
 */

import {
  bindLabOptions,
  enableLabControls,
  fillLabText,
  labElement,
  labElements,
  setLabSentence,
  setLabVerdict,
} from './lab-shared.js';
import {
  DEFAULT_SETTINGS,
  EVENTS,
  PRESETS,
  buildSpl,
  evaluate,
  presetOf,
} from './lab-detection-engine.js';

/** @typedef {import('./lab-detection-engine.js').Settings} Settings */
/** @typedef {import('./lab-shared.js').LabVerdictKind} LabVerdictKind */

const SVG_NS = 'http://www.w3.org/2000/svg';
const TRACK_PAD = 12;
const MINUTE_SCALE = 9.6;
const TRACK_HEIGHT = 32;

/**
 * Maps a minute offset (0..60) into the padded SVG coordinate space (12..588) so boundary marks
 * at 0m and 60m stay clear of the track edges.
 * @param {number} minute
 * @returns {number}
 */
const toX = (minute) => Math.round((TRACK_PAD + minute * MINUTE_SCALE) * 100) / 100;

/** @type {Record<string, LabVerdictKind>} */
const VERDICT_KINDS = {
  detected: 'allow',
  missed: 'deny',
  'false-alert': 'warn',
  quiet: 'neutral',
};

/**
 * @param {string} tag
 * @param {string} className
 * @param {Record<string, number>} geometry
 * @returns {SVGElement}
 */
function svgShape(tag, className, geometry) {
  const shape = document.createElementNS(SVG_NS, tag);
  shape.setAttribute('class', className);
  Object.entries(geometry).forEach(([name, value]) => shape.setAttribute(name, String(value)));
  return shape;
}

/**
 * Draws the failure and success marks of one source; they do not depend on the settings.
 * Success marks use a non-scaling-stroke point line so they stay square at every track width.
 * @param {HTMLElement} row
 * @param {string} id
 * @returns {void}
 */
function drawMarks(row, id) {
  const layer = labElement(row, '[data-layer="marks"]');
  EVENTS[id].forEach((event) => {
    const x = toX(event.minute);
    layer.appendChild(
      event.ok
        ? svgShape('line', 'lab-det-mark lab-det-mark--ok', {
            x1: x,
            x2: x,
            y1: 26,
            y2: 26.01,
          })
        : svgShape('line', 'lab-det-mark lab-det-mark--fail', {
            x1: x,
            x2: x,
            y1: 6,
            y2: 19,
          })
    );
  });
}

/**
 * @param {HTMLElement} row
 * @param {import('./lab-detection-engine.js').SourceResult} result
 * @returns {void}
 */
function drawResult(row, result) {
  const buckets = labElement(row, '[data-layer="buckets"]');
  const alerts = labElement(row, '[data-layer="alerts"]');
  buckets.replaceChildren(
    ...result.buckets
      .filter((bucket) => bucket.fired)
      .flatMap((bucket) => {
        const startX = toX(bucket.start);
        const endX = toX(bucket.end);
        return [
          svgShape('rect', 'lab-det-bucket', {
            x: startX,
            y: 1,
            width: Math.round((endX - startX) * 100) / 100,
            height: TRACK_HEIGHT - 2,
          }),
          svgShape('line', 'lab-det-bucket-top', {
            x1: startX,
            x2: endX,
            y1: 1.5,
            y2: 1.5,
          }),
        ];
      })
  );
  alerts.replaceChildren(
    ...result.alerts.flatMap((minute) => {
      const x = toX(minute);
      return [
        svgShape('line', 'lab-det-alert', { x1: x, x2: x, y1: 4, y2: TRACK_HEIGHT - 1 }),
        svgShape('line', 'lab-det-alert lab-det-alert--head', {
          x1: x,
          x2: x,
          y1: 4,
          y2: 4.01,
        }),
      ];
    })
  );
}

/**
 * @param {number} count
 * @returns {'zero' | 'one' | 'many'}
 */
const amount = (count) => (count === 0 ? 'zero' : count === 1 ? 'one' : 'many');

/**
 * Fills the three server-rendered summary sentences from their `data-t-*` templates, choosing
 * each by its count so a zero or a single item reads naturally.
 * @param {HTMLElement} summary
 * @param {import('./lab-detection-engine.js').Evaluation['summary']} counts
 * @returns {void}
 */
function summarize(summary, { detected, missed, falseAlerts, alerts }) {
  const values = { detected, missed, total: detected + missed, false: falseAlerts, alerts };
  /** @type {Record<string, string>} */
  const keys = {
    attacks: `attacks-${missed === 0 ? 'all' : detected === 0 ? 'none' : 'some'}`,
    false: `false-${amount(falseAlerts)}`,
    alerts: `alerts-${amount(alerts)}`,
  };
  Object.entries(keys).forEach(([part, key]) => {
    setLabSentence(
      labElement(summary, `[data-summary-part="${part}"]`),
      fillLabText(summary.getAttribute(`data-t-${key}`) ?? '', values)
    );
  });
}

/**
 * @returns {void}
 */
export function initLabDetection() {
  const panel = document.getElementById('lab-detection');
  if (!panel) return;
  const input = /** @type {HTMLInputElement} */ (labElement(panel, 'input[name="threshold"]'));
  const readout = labElement(panel, '[data-threshold-value]');
  const rowList = labElement(panel, '.lab-det-rows');
  const summary = labElement(panel, '[data-summary]');
  const spl = labElement(panel, '[data-spl]');
  const switches = labElements(panel, '[data-toggle]');
  const [presetGroup, windowGroup, modeGroup] = ['preset', 'window', 'mode'].map((name) =>
    labElement(panel, `[data-group="${name}"]`)
  );

  const rows = labElements(panel, '[data-source]');
  rows.forEach((row) => drawMarks(row, row.getAttribute('data-source') ?? ''));
  /** @param {HTMLElement} button */
  const switchName = (button) =>
    button.getAttribute('data-toggle') === 'exception' ? 'exception' : 'suppression';

  /** @type {Settings} */
  let state = { ...DEFAULT_SETTINGS };
  const setPreset = bindLabOptions(presetGroup, (value) => {
    state = { ...state, ...PRESETS[value], exception: false, suppression: true };
    render(true);
  });
  const setWindow = bindLabOptions(windowGroup, (value) => {
    state = { ...state, window: Number(value) };
    render(false);
  });
  const setMode = bindLabOptions(modeGroup, (value) => {
    state = { ...state, mode: value === 'distinct' ? 'distinct' : 'count' };
    render(false);
  });
  input.addEventListener('input', () => {
    state = { ...state, threshold: Number(input.value) };
    render(false);
  });
  switches.forEach((button) => {
    button.addEventListener('click', () => {
      const name = switchName(button);
      state = { ...state, [name]: !state[name] };
      render(false);
    });
  });

  /**
   * @param {boolean} syncControls - True when a preset replaced the values the controls show.
   * @returns {void}
   */
  const render = (syncControls) => {
    if (syncControls) {
      input.value = String(state.threshold);
      setWindow(String(state.window));
      setMode(state.mode);
    }
    readout.textContent = String(state.threshold);
    setPreset(presetOf(state));
    switches.forEach((button) => {
      button.setAttribute('aria-checked', String(state[switchName(button)]));
    });
    const result = evaluate(state);
    result.sources.forEach((source) => {
      const row = rows.find((candidate) => candidate.getAttribute('data-source') === source.id);
      if (!row) return;
      row.setAttribute('data-outcome', source.outcome);
      setLabVerdict(
        labElement(row, '.lab-verdict'),
        VERDICT_KINDS[source.outcome],
        rowList.getAttribute(`data-label-${source.outcome}`) ?? ''
      );
      drawResult(row, source);
    });
    const { detected, missed, falseAlerts, alerts } = result.summary;
    summary.setAttribute('data-detected', String(detected));
    summary.setAttribute('data-missed', String(missed));
    summary.setAttribute('data-false-alerts', String(falseAlerts));
    summary.setAttribute('data-alerts', String(alerts));
    summarize(summary, result.summary);
    spl.textContent = buildSpl(state);
  };

  enableLabControls(panel);
  render(true);
}
