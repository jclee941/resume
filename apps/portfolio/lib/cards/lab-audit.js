const { escapeHtml } = require('../template-sanitizer');
const { AUDIT_CASE } = require('../hero-content-data');

/** @typedef {import('./lab-common').LabLocale} LabLocale */

/** @type {Record<LabLocale, { record: string, rows: string[][], question: string, choices: string[][], source: string }>} */
const COPY = {
  ko: {
    record: '합성 DLP 변경 기록',
    rows: [
      [
        '승인 기록',
        '관리 단말의 외부 파일 업로드 차단. 보안 담당자의 사전 승인 기록이 첨부되어 있습니다.',
      ],
      [
        '적용 설정',
        '변경 후 정책 내보내기: 대상은 관리 단말, 외부 파일 업로드는 차단. 승인된 변경과 같은 기록 식별자를 사용합니다.',
      ],
      [
        '검증 기록',
        '점검 계획만 첨부되어 있습니다. 실행 시각, 사용한 정책 버전, 테스트 입력과 결과 로그는 없습니다.',
      ],
    ],
    question: '검토를 마치기 전에 보완할 증빙을 골라 설명을 확인하세요.',
    choices: [
      [
        '승인 기록',
        '이 예시에는 승인 주체와 변경 범위가 있습니다. 승인 자체는 실행 결과를 증명하지 않으므로 다음 기록과 비교해야 합니다.',
      ],
      [
        '적용 설정',
        '정책 내보내기의 대상과 차단 동작은 승인 범위와 일치합니다. 하지만 설정값만으로 실제 파일 업로드가 차단됐다고 결론낼 수는 없습니다.',
      ],
      [
        '변경 후 검증 기록',
        '누락된 증빙입니다. 승인된 범위의 테스트 단말에서 차단 대상 업로드와 허용 대상 전송을 점검하고, 실행 시각·정책 버전·입력·결과 로그를 같은 변경 기록에 연결해야 합니다. 현재 기록만으로 검증 완료를 판단할 수 없습니다.',
      ],
    ],
    source: '실제 DLP 운영·감사 대응 경력 보기',
  },
  en: {
    record: 'Synthetic DLP change record',
    rows: [
      [
        'Approval record',
        'Block external file uploads on managed devices. Prior approval from the security owner is attached.',
      ],
      [
        'Applied configuration',
        'Post-change policy export: managed devices; external file uploads blocked. It references the same change record as the approval.',
      ],
      [
        'Verification record',
        'Only a test plan is attached. There is no execution time, policy version, test input or result log.',
      ],
    ],
    question: 'Choose the evidence that needs follow-up before closing the review, then read why.',
    choices: [
      [
        'Approval record',
        'This example includes the approver and the scope of the change. Approval alone does not demonstrate the outcome, so compare it with the remaining records.',
      ],
      [
        'Applied configuration',
        'The exported scope and blocking action match the approval. A configured value alone does not establish that an actual upload was blocked.',
      ],
      [
        'Post-change verification',
        'This evidence is missing. Test both a blocked upload and an allowed transfer on an authorized test device. Link the execution time, policy version, inputs and result logs to the same change record. The available record cannot establish that verification is complete.',
      ],
    ],
    source: 'View the actual DLP operations and audit role',
  },
  ja: {
    record: '架空のDLP変更記録',
    rows: [
      [
        '承認記録',
        '管理対象端末からの外部ファイル送信を遮断します。セキュリティ担当者の事前承認記録が添付されています。',
      ],
      [
        '適用設定',
        '変更後のポリシー出力では、管理対象端末の外部ファイル送信が遮断に設定されています。承認と同じ変更記録を参照しています。',
      ],
      [
        '検証記録',
        '添付されているのはテスト計画だけです。実行時刻、ポリシーの版、入力と結果のログがありません。',
      ],
    ],
    question: 'レビューを完了する前に補うべき証跡を選び、理由を確認してください。',
    choices: [
      [
        '承認記録',
        'この例には承認者と変更範囲が記録されています。ただし承認だけでは実行結果を証明できないため、他の記録と比較します。',
      ],
      [
        '適用設定',
        '出力された対象範囲と遮断動作は承認内容と一致しています。ただし設定値だけでは実際のファイル送信が遮断されたとは判断できません。',
      ],
      [
        '変更後の検証記録',
        '不足している証跡です。承認されたテスト端末で遮断対象の送信と許可対象の転送を確認し、実行時刻、ポリシーの版、入力と結果ログを同じ変更記録に関連付けます。現在の記録だけでは検証完了と判断できません。',
      ],
    ],
    source: '実際のDLP運用・監査対応の職務を見る',
  },
};

/** @param {LabLocale} locale */
function renderBody(locale) {
  const copy = COPY[locale];
  const records = copy.rows.map(
    ([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`
  );
  const choices = copy.choices.map(
    ([label, explanation]) =>
      `<details><summary>${escapeHtml(label)}</summary><p>${escapeHtml(explanation)}</p></details>`
  );
  const source = AUDIT_CASE?.careerId
    ? `<a class="lab-audit__source" href="#career-${escapeHtml(encodeURIComponent(AUDIT_CASE.careerId))}">${escapeHtml(copy.source)}</a>`
    : '';
  return (
    `<div class="lab-audit"><dl aria-label="${escapeHtml(copy.record)}">${records.join('')}</dl>` +
    `<p id="lab-audit-question">${escapeHtml(copy.question)}</p>` +
    `<div class="lab-audit__choices" role="group" aria-labelledby="lab-audit-question">${choices.join('')}</div>${source}</div>`
  );
}

/** @type {import('./lab-common').LabDemo} */
module.exports = {
  id: 'audit',
  tabLabel: { ko: '감사 증빙', en: 'Audit evidence', ja: '監査証跡' },
  title: {
    ko: '이 변경 기록으로 검토를 마칠 수 있을까?',
    en: 'Is this change record ready to close?',
    ja: 'この変更記録でレビューを完了できる？',
  },
  description: {
    ko: '가상의 DLP 정책 변경입니다. 승인 내용과 적용 설정, 검증 기록을 비교하세요.',
    en: 'A fictional DLP policy change. Compare the approval, applied configuration and verification record.',
    ja: '架空のDLPポリシー変更です。承認内容、適用設定、検証記録を比較してください。',
  },
  renderBody,
};
