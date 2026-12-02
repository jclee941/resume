const { renderSentence } = require('../../../apps/portfolio/lib/cards/lab-common');
const { COPY } = require('../../../apps/portfolio/lib/cards/lab-firewall-copy');
const detection = require('../../../apps/portfolio/lib/cards/lab-detection-copy');
const { CHECKS, UI } = require('../../../apps/portfolio/lib/cards/lab-headers-copy');
const { createFakeElement } = require('../../helpers/fake-dom');

const MODULES = '../../../apps/portfolio/src/scripts/modules';
const copy = (ko, en, ja) => ({ ko, en, ja });
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const strip = (html) =>
  html.replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]);

describe('renderSentence', () => {
  test('joins the words of a Korean phrase into one inline block and leaves a single word bare', () => {
    expect(renderSentence(copy('규칙은 적용되지\u00a0않습니다.', '', ''), 'ko')).toBe(
      '규칙은 <span class="lab-phrase">적용되지 않습니다.</span>'
    );
  });

  test('ends a Japanese phrase at 、 and 。 and at U+200B, and keeps a katakana word whole', () => {
    expect(renderSentence(copy('', '', 'ルールは\u200b適用されず、結果は同じです。'), 'ja')).toBe(
      '<span class="lab-phrase"><span class="atomic-phrase">ルール</span>は</span>' +
        '<span class="lab-phrase">適用されず、</span><span class="lab-phrase">結果は同じです。</span>'
    );
  });

  test('leaves English words breakable and keeps a short hyphenated token whole', () => {
    expect(renderSentence(copy('', 'Exception (svc-batch)', ''), 'en')).toBe(
      'Exception (<span class="atomic-phrase">svc-batch</span>)'
    );
  });
});

describe('setLabSentence', () => {
  let shared;
  beforeAll(async () => {
    shared = await import(`${MODULES}/lab-shared.js`);
  });
  beforeEach(() => {
    global.document = { createElement: createFakeElement };
  });
  afterEach(() => {
    delete global.document;
  });

  const place = (text) => {
    const element = createFakeElement('p');
    shared.setLabSentence(element, text);
    return element;
  };
  const shape = (element) =>
    element.children
      .map((child) => (child.nodeType === 1 ? `[${child.textContent}]` : child.textContent))
      .join('');

  test('places the phrases the server renderer makes', () => {
    expect(shape(place('규칙은 적용되지\u00a0않습니다.'))).toBe('규칙은 [적용되지 않습니다.]');
    expect(shape(place('ルールは\u200b適用されず、結果は同じです。'))).toBe(
      '[ルールは][適用されず、][結果は同じです。]'
    );
  });

  test('keeps a joined name in one phrase with the words tied to it', () => {
    const name = shared.joinLabWords('사용자망 → 서버망 차단');
    expect(shape(place(`‘${name}’\u00a0규칙은 적용되지\u00a0않습니다.`))).toBe(
      '[‘사용자망 → 서버망 차단’ 규칙은] [적용되지 않습니다.]'
    );
  });

  test('starts a new line at U+2028, as the server renderer does', () => {
    const text = '첫\u00a0문장입니다.\u2028둘째\u00a0문장입니다.';
    const elements = place(text).children.filter((child) => child.nodeType === 1);
    expect(elements.map((child) => child.tagName)).toEqual(['SPAN', 'BR', 'SPAN']);
    expect(renderSentence(copy(text, '', ''), 'ko')).toBe(
      '<span class="lab-phrase">첫 문장입니다.</span><br><span class="lab-phrase">둘째 문장입니다.</span>'
    );
  });

  test.each(['ko', 'en', 'ja'])(
    'splits every %s sentence of the lab copy where the server does',
    (locale) => {
      const sentences = [
        ...Object.values(COPY),
        ...Object.values(UI),
        ...CHECKS.map((check) => check.explanation),
        detection.legend,
        ...Object.values(detection.activity),
        ...Object.values(detection.summary),
      ];
      for (const sentence of sentences) {
        const html = renderSentence(sentence, locale);
        const element = place(sentence[locale]);
        expect(element.textContent).toBe(strip(html));
        expect(element.children.filter((child) => child.className === 'lab-phrase')).toHaveLength(
          (html.match(/class="lab-phrase"/g) ?? []).length
        );
        expect(element.children.filter((child) => child.tagName === 'BR')).toHaveLength(
          (html.match(/<br>/g) ?? []).length
        );
      }
    }
  );
});
