const { escapeHtml } = require('../template-sanitizer');

const OUTPUTS = { ko: '병렬 출력', en: 'Parallel outputs', ja: '並列出力' };

/**
 * @typedef {{ x: number, width: number, cx: number, label: string }} BoxCell
 * @typedef {{ boxes: BoxCell[], caption: string }} BoxRow
 */

/**
 * @param {string} diagram
 * @returns {BoxRow[]}
 */
function parseBoxRows(diagram) {
  /** @type {BoxRow[]} */
  const rows = [];
  /** @type {Array<{ x: number, width: number, parts: string[] }> | null} */
  let active = null;
  /** @type {string[]} */
  let pendingCaptions = [];

  for (const line of String(diagram || '').split('\n')) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('┌')) {
      active = [...line.matchAll(/┌─+┐/g)].map((match) => ({
        x: match.index ?? 0,
        width: match[0].length,
        parts: [],
      }));
    } else if (active && trimmed.startsWith('│')) {
      for (const match of line.matchAll(/│([^│]*)│/g)) {
        const start = match.index ?? 0;
        const target = active.find((box) => Math.abs(box.x - start) <= 2);
        if (target) {
          const text = match[1].trim();
          if (text) target.parts.push(text);
        }
      }
    } else if (active && trimmed.startsWith('└')) {
      const boxes = active
        .map((box) => ({
          x: box.x,
          width: box.width,
          cx: box.x + box.width / 2,
          label: box.parts.join(' ').replace(/\s+/g, ' ').trim(),
        }))
        .filter((box) => box.label);
      if (boxes.length) {
        rows.push({ boxes, caption: pendingCaptions.join(' ').trim() });
        pendingCaptions = [];
      }
      active = null;
    } else if (!active) {
      const caption = line
        .replace(/[┌┐└┘├┤┬┴┼─│▼▽↓↑←→]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (caption && rows.length > 0) pendingCaptions.push(caption);
    }
  }

  return rows;
}

/**
 * @param {BoxRow[]} rows
 * @returns {{ steps: Array<{ label: string, caption: string }>, branches: Array<Array<{ label: string, caption: string }>> } | null}
 */
function buildFlowModel(rows) {
  if (rows.length < 2) return null;
  /** @type {Array<{ label: string, caption: string }>} */
  const steps = [];
  let forkIndex = -1;

  for (let i = 0; i < rows.length; i++) {
    if (rows[i].boxes.length === 1) {
      steps.push({ label: rows[i].boxes[0].label, caption: rows[i].caption });
    } else {
      forkIndex = i;
      break;
    }
  }

  if (forkIndex === -1) return { steps, branches: [] };
  if (steps.length === 0) return null;

  const forkRow = rows[forkIndex];
  const branches = forkRow.boxes.map((box) => ({
    cx: box.cx,
    steps: [{ label: box.label, caption: '' }],
  }));

  for (let i = forkIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.boxes.length !== 1) return null;
    const box = row.boxes[0];
    let best = branches[0];
    let bestDist = Math.abs(box.cx - best.cx);
    for (const candidate of branches.slice(1)) {
      const dist = Math.abs(box.cx - candidate.cx);
      if (dist < bestDist) {
        best = candidate;
        bestDist = dist;
      }
    }
    best.cx = box.cx;
    best.steps.push({ label: box.label, caption: row.caption });
  }

  return { steps, branches: branches.map((branch) => branch.steps) };
}

/**
 * @param {Array<{ label: string, caption: string }>} branchSteps
 * @returns {string}
 */
function renderBranch(branchSteps) {
  if (branchSteps.length === 1) {
    return `<li><span class="architecture-output__label">${escapeHtml(branchSteps[0].label)}</span></li>`;
  }
  const items = branchSteps
    .map((step, index) => {
      const caption =
        index > 0 && step.caption
          ? `<span class="architecture-branch-step__caption">${escapeHtml(step.caption)}</span>`
          : '';
      return `<li class="architecture-branch-step">${caption}<span class="architecture-branch-step__label">${escapeHtml(step.label)}</span></li>`;
    })
    .join('');
  return `<li class="architecture-output--chain"><ol class="architecture-branch-steps">${items}</ol></li>`;
}

/**
 * @param {string} diagram
 * @param {'ko' | 'en' | 'ja'} locale
 * @returns {string}
 */
function renderCaseArchitecture(diagram, locale) {
  const raw = escapeHtml(diagram);
  const rows = parseBoxRows(diagram);
  const model = buildFlowModel(rows);
  let content;

  if (model) {
    const items = model.steps.map((step, index) => {
      const captioned = index > 0 && Boolean(step.caption);
      const captionHtml = captioned
        ? `<span class="architecture-step__caption">${escapeHtml(step.caption)}</span>`
        : '';
      const hasBranches = index === model.steps.length - 1 && model.branches.length >= 2;
      const outputsClass = model.branches.some((branch) => branch.length > 1)
        ? 'architecture-outputs architecture-outputs--chained'
        : 'architecture-outputs';
      const branches = hasBranches
        ? `<ul class="${outputsClass}" aria-label="${OUTPUTS[locale]}">${model.branches.map(renderBranch).join('')}</ul>`
        : '';
      const classes = ['architecture-step'];
      if (captioned) classes.push('architecture-step--captioned');
      if (hasBranches) classes.push('architecture-step--fork');
      return `<li class="${classes.join(' ')}">${captionHtml}<span class="architecture-step__index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><span class="architecture-step__label">${escapeHtml(step.label)}</span>${branches}</li>`;
    });
    content = `<ol class="architecture-steps">${items.join('')}</ol>`;
  } else {
    content = `<div class="architecture-diagram" tabindex="0"><pre class="architecture-diagram__text">${raw}</pre></div>`;
  }
  return `<div class="case-study__architecture"><div class="architecture-flow">${content}</div></div>`;
}

module.exports = { renderCaseArchitecture };
