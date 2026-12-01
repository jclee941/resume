const { escapeHtml } = require('../template-sanitizer');

const OUTPUTS = { ko: '병렬 출력', en: 'Parallel outputs', ja: '並列出力' };

/** @param {string} diagram */
function boxRows(diagram) {
  const rows = [];
  /** @type {string[][] | null} */
  let boxes = null;
  for (const line of diagram.split('\n')) {
    if (line.trimStart().startsWith('┌')) boxes = [];
    else if (boxes && line.trimStart().startsWith('│')) {
      for (const [column, match] of [...line.matchAll(/│([^│]*)│/g)].entries()) {
        (boxes[column] ||= []).push(match[1].trim());
      }
    } else if (boxes && line.trimStart().startsWith('└')) {
      rows.push(boxes.map((parts) => parts.join(' ').trim()));
      boxes = null;
    }
  }
  return rows;
}

/**
 * @param {string} diagram
 * @param {'ko' | 'en' | 'ja'} locale
 */
function renderCaseArchitecture(diagram, locale) {
  const raw = escapeHtml(diagram);
  if (!/▼[^\n]*▼/.test(diagram)) return `<pre class="case-study__architecture">${raw}</pre>`;

  const rows = boxRows(diagram);
  const outputs = rows.pop() || [];
  const hasCaption = diagram
    .split('\n')
    .some((line) => /[^\s┌┐└┘├┤┬┴┼─│▼]/u.test(line) && !/^\s*│.*│\s*$/u.test(line));
  let content;
  if (outputs.length >= 2 && rows.length && rows.every((row) => row.length === 1) && !hasCaption) {
    const items = rows.map(([label], index) => {
      const branches =
        index === rows.length - 1
          ? `<ul class="architecture-outputs" aria-label="${OUTPUTS[locale]}">${outputs.map((output) => `<li>${escapeHtml(output)}</li>`).join('')}</ul>`
          : '';
      return `<li class="architecture-step"><span class="architecture-step__index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><span class="architecture-step__label">${escapeHtml(label)}</span>${branches}</li>`;
    });
    content = `<ol class="architecture-steps">${items.join('')}</ol>`;
  } else {
    content = `<div class="architecture-diagram" tabindex="0"><pre class="architecture-diagram__text">${raw}</pre></div>`;
  }
  return `<div class="case-study__architecture"><div class="architecture-flow">${content}</div></div>`;
}

module.exports = { renderCaseArchitecture };
