const { escapeHtml } = require('../template-sanitizer');

const COPY = {
  ko: {
    title: '금융상품 응답의 필드가 바뀌면?',
    description:
      '단가 필드명이 바뀌면 DTO 검증에서 누락된 필드를 표시하고 평가액 계산을 중단합니다.',
    contract:
      '가상 상품의 평가액을 계산합니다. 응답 계약에는 수량(units)과 원화 단가(unitPriceKRW)가 숫자로 정의돼 있습니다.',
    choose: '비교할 가상 응답',
    normal: '정상 응답',
    changed: '단가 필드명 변경',
    pass: 'DTO 검증 통과 · 평가액',
    fail: 'DTO 검증 실패 · 평가액 계산 중단',
    missing: '필수 단가 필드가 없습니다. 입력 오류에 누락된 필드 경로를 표시합니다.',
    role: '실제 담당 업무',
  },
  en: {
    title: 'What if a financial product response changes?',
    description:
      'When the price field is renamed, DTO validation identifies the missing field and stops the valuation.',
    contract:
      'Value a fictional holding. The response contract requires two numbers: quantity (units) and unit price in won (unitPriceKRW).',
    choose: 'Compare mock responses',
    normal: 'Valid response',
    changed: 'Renamed price field',
    pass: 'DTO validation passed · Holding value',
    fail: 'DTO validation failed · Valuation stopped',
    missing: 'The required price field is missing. The input error identifies its expected path.',
    role: 'My work on the service',
  },
  ja: {
    title: '金融商品の応答で項目名が変わったら？',
    description: '単価の項目名が変わると、DTO検証で不足した項目を示し、評価額の計算を中止します。',
    contract:
      '架空の商品の評価額を計算します。応答には数量（units）とウォン建て単価（unitPriceKRW）の数値が必要です。',
    choose: '比較する模擬応答',
    normal: '正常な応答',
    changed: '単価の項目名を変更',
    pass: 'DTO検証に合格 · 評価額',
    fail: 'DTO検証でエラー · 評価額の計算を中止',
    missing: '必須の単価が見つかりません。入力エラーに不足した項目のパスを表示します。',
    role: '実務で担当したこと',
  },
};

const FIXTURES = [
  { units: 3, unitPriceKRW: 1200 },
  { units: 3, priceKRW: 1200 },
];

/**
 * @param {(typeof FIXTURES)[number]} response
 * @param {typeof COPY.ko} copy
 * @param {keyof typeof COPY} locale
 * @param {number} index
 */
function renderExample(response, copy, locale, index) {
  const { units, unitPriceKRW } = response;
  const valid =
    Number.isFinite(units) && typeof unitPriceKRW === 'number' && Number.isFinite(unitPriceKRW);
  const outcome = valid
    ? `${units} × ${unitPriceKRW.toLocaleString(locale)} = ${(units * unitPriceKRW).toLocaleString(locale)} KRW`
    : `<code>product.${Number.isFinite(units) ? 'unitPriceKRW' : 'units'}</code> · ${copy.missing}`;
  return `<div class="finance-example"><pre><code>${escapeHtml(JSON.stringify({ product: response }, null, 2))}</code></pre><div id="finance-outcome-${index}"><strong>${valid ? copy.pass : copy.fail}</strong><p>${outcome}</p></div></div>`;
}

/** @param {keyof typeof COPY} locale */
function financeTitle(locale) {
  return COPY[locale].title;
}

/**
 * @param {{ period: string, description?: string }} career
 * @param {keyof typeof COPY} locale
 * @param {'h2'|'h3'} [heading]
 */
function financeCaseContent(career, locale, heading = 'h3') {
  const copy = COPY[locale];
  const choices = [copy.normal, copy.changed]
    .map(
      (label, i) =>
        `<label class="lab-option"><input type="radio" name="finance-response" value="${i ? 'changed' : 'normal'}" aria-describedby="finance-outcome-${i}"${i ? '' : ' checked'}> ${label}</label>`
    )
    .join('');
  const results = FIXTURES.map((response, i) => renderExample(response, copy, locale, i)).join('');
  const body = `<div class="case-study__body" id="finance-response" tabindex="-1"><p>${copy.contract}</p><fieldset class="lab-group finance-selector"><legend class="lab-group__label">${copy.choose}</legend><div class="lab-group__options">${choices}</div>${results}</fieldset><${heading}>${copy.role}</${heading}><p>${escapeHtml(career.description || '')}</p></div>`;
  return { title: copy.title, description: copy.description, body };
}

module.exports = { financeTitle, financeCaseContent };
