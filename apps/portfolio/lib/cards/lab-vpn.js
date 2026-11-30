const { escapeHtml } = require('../template-sanitizer');
const { VPN_CASE } = require('../hero-content-data');

/** @typedef {import('./lab-common').LabLocale} LabLocale */

/** @type {Record<LabLocale, { clues: string[][], finding: string, source: string }>} */
const COPY = {
  ko: {
    clues: [
      [
        '단말 비교',
        '같은 게이트웨이에 접속했는데 한 단말만 끊겼습니다. 두 단말의 설정 차이부터 살펴봅니다.',
      ],
      [
        '세션 기록',
        '양쪽 모두 인증에 성공했습니다. 문제가 생긴 단말은 터널이 열린 뒤 통신이 멈췄습니다. 인증 이후의 흐름을 비교합니다.',
      ],
      [
        '변경 이력',
        '문제가 생긴 단말에만 새 백신 프로파일이 적용됐습니다. 적용 시점이 겹치므로 프로파일을 달리한 테스트 단말과 비교할 근거가 생겼습니다.',
      ],
    ],
    finding: '실제 장애에서 찾은 원인',
    source: '당시 담당 경력 보기',
  },
  en: {
    clues: [
      [
        'Compare devices',
        'Both devices used the same gateway. Only one disconnected. Start with the differences between their local settings.',
      ],
      [
        'Read the session log',
        'Both devices authenticated. Traffic on the affected device stopped after its tunnel opened. Compare what happened after sign-in.',
      ],
      [
        'Check the change history',
        'Only the affected device received a new antivirus profile before the failures began. That makes the profile worth testing on comparable devices.',
      ],
    ],
    finding: 'What I found in the actual incident',
    source: 'View the role',
  },
  ja: {
    clues: [
      [
        '端末を比較する',
        '同じゲートウェイを使っても、切断されたのは片方の端末だけでした。まず端末ごとの設定の違いを調べます。',
      ],
      [
        'セッション記録を読む',
        '認証は両端末とも成功しました。問題の端末はトンネルが開いた後に通信が止まりました。認証後の通信を比較します。',
      ],
      [
        '変更履歴を確認する',
        '切断が始まる前に、新しいウイルス対策プロファイルが問題の端末だけに適用されました。プロファイルを変えたテスト端末で比較する手がかりになります。',
      ],
    ],
    finding: '実際の障害で特定した原因',
    source: '当時の担当業務を見る',
  },
};

/** @param {LabLocale} locale */
function renderBody(locale) {
  const { clues, finding, source } = COPY[locale];
  const rows = clues.map(
    ([label, text]) =>
      `<details><summary>${escapeHtml(label)}</summary><p>${escapeHtml(text)}</p></details>`
  );
  if (VPN_CASE?.finding?.[locale] && VPN_CASE.careerId) {
    const href = `#career-${encodeURIComponent(VPN_CASE.careerId)}`;
    rows.push(
      `<details><summary>${escapeHtml(finding)}</summary><p>${escapeHtml(VPN_CASE.finding[locale])} <a href="${escapeHtml(href)}">${escapeHtml(source)}</a></p></details>`
    );
  }
  return `<div class="vpn-clues">${rows.join('')}</div>`;
}

/** @type {import('./lab-common').LabDemo} */
module.exports = {
  id: 'vpn',
  tabLabel: { ko: 'VPN 진단', en: 'VPN', ja: 'VPN診断' },
  title: {
    ko: '재택근무 VPN은 왜 끊겼을까?',
    en: 'Why did the remote worker’s VPN drop?',
    ja: '在宅勤務のVPNはなぜ切れた？',
  },
  description: {
    ko: '예시 상황입니다. VPN이 연결된 직후 끊겼습니다. 먼저 확인할 단서를 골라 보세요.',
    en: 'In this fictional scenario, the VPN drops just after connecting. Which evidence would you check first?',
    ja: '架空の事例です。VPNが接続直後に切れました。最初に確認したい手がかりを選んでください。',
  },
  renderBody,
};
