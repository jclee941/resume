/**
 * Interface copy of the firewall demo. Templates use `{rule}` and `{by}` placeholders that the
 * browser module fills from the rule names in the markup.
 * @module cards/lab-firewall-copy
 */

/** @typedef {import('./lab-common').LabCopy} LabCopy */

/** @type {Record<string, LabCopy>} */
const COPY = {
  samples: { ko: '샘플\u00a0패킷', en: 'Sample packets', ja: 'サンプルパケット' },
  packet: { ko: '패킷', en: 'Packet', ja: 'パケット' },
  source: { ko: '출발지\u00a0IPv4', en: 'Source IPv4', ja: '送信元\u00a0IPv4' },
  destination: { ko: '목적지\u00a0IPv4', en: 'Destination IPv4', ja: '宛先\u00a0IPv4' },
  protocol: { ko: '프로토콜', en: 'Protocol', ja: 'プロトコル' },
  port: { ko: '목적지\u00a0포트', en: 'Destination port', ja: '宛先ポート' },
  submit: { ko: '평가', en: 'Evaluate', ja: '評価' },
  reset: { ko: '기본\u00a0정책으로\u00a0복원', en: 'Reset policy', ja: '初期ポリシーに戻す' },
  errorAddress: {
    ko: 'IPv4\u00a0주소\u00a0형식이 올바르지\u00a0않습니다. 예:\u00a010.20.5.14',
    en: 'Not a valid IPv4 address. Example:\u00a010.20.5.14',
    ja: 'IPv4\u00a0アドレスの形式が\u200b正しくありません。例:\u00a010.20.5.14',
  },
  errorPort: {
    ko: '1에서\u00a065535까지 정수로\u00a0입력하세요.',
    en: 'Enter a whole number from 1 to 65535.',
    ja: '1\u00a0から\u00a065535\u00a0まで、整数で入力します。',
  },
  policy: {
    ko: '정책: 위에서\u00a0아래로\u00a0평가합니다',
    en: 'Policy: evaluated from top to bottom',
    ja: 'ポリシー: 上から順に評価します',
  },
  colRule: { ko: '규칙', en: 'Rule', ja: 'ルール' },
  colRoute: {
    ko: '출발지,\u00a0목적지',
    en: 'From, to',
    ja: '送信元、宛先',
  },
  colService: { ko: '서비스', en: 'Service', ja: 'サービス' },
  colAction: { ko: '동작', en: 'Action', ja: '動作' },
  colState: { ko: '평가\u00a0결과', en: 'Trace', ja: '評価結果' },
  colOrder: { ko: '순서와\u00a0사용', en: 'Controls', ja: '順序と有効' },
  allow: { ko: '허용', en: 'Allow', ja: '許可' },
  deny: { ko: '차단', en: 'Deny', ja: '拒否' },
  idle: { ko: '미평가', en: 'Not evaluated', ja: '未評価' },
  moveUp: { ko: '위로\u00a0이동', en: 'Move up', ja: '上へ移動' },
  moveDown: { ko: '아래로\u00a0이동', en: 'Move down', ja: '下へ移動' },
  enabled: { ko: '사용', en: 'Enabled', ja: '有効' },
  fixed: { ko: '고정', en: 'Fixed', ja: '固定' },
  stateMatch: { ko: '일치:\u00a0결정', en: 'Matched: decides', ja: '一致:\u00a0決定' },
  stateSource: {
    ko: '불일치:\u00a0출발지',
    en: 'Not\u00a0matched: source',
    ja: '不一致: 送信元',
  },
  stateDestination: {
    ko: '불일치:\u00a0목적지',
    en: 'Not\u00a0matched: destination',
    ja: '不一致: 宛先',
  },
  stateService: {
    ko: '불일치:\u00a0서비스',
    en: 'Not\u00a0matched: service',
    ja: '不一致: サービス',
  },
  stateSkipped: { ko: '평가하지\u00a0않음', en: 'Not\u00a0evaluated', ja: '未評価' },
  stateDisabled: {
    ko: '꺼져\u00a0있어\u00a0건너뜀',
    en: 'Off,\u00a0skipped',
    ja: '無効、スキップ',
  },
  reason: {
    ko: '처음\u00a0일치한\u00a0규칙: {rule}',
    en: 'First matching rule: {rule}',
    ja: '最初に一致したルール: {rule}',
  },
  reasonImplicit: {
    ko: '일치한\u00a0규칙이\u00a0없어 암묵적\u00a0차단이\u00a0적용됩니다.',
    en: 'No rule matched, so the implicit deny applies.',
    ja: '一致するルールがないため、暗黙の拒否が適用されます。',
  },
  check: { ko: '정책\u00a0점검', en: 'Policy check', ja: 'ポリシー点検' },
  pending: {
    ko: '정책\u00a0점검은 스크립트가\u00a0실행되면\u00a0표시됩니다.',
    en: 'The policy check appears once scripts run.',
    ja: 'ポリシー点検は\u200bスクリプトの実行後に表示されます。',
  },
  covered: {
    ko: '‘{rule}’\u00a0규칙은 적용되지\u00a0않습니다.\u2028‘{by}’\u00a0규칙이 같은\u00a0패킷을\u00a0먼저\u00a0{action}.',
    en: '“{rule}” never applies.\u2028“{by}” {action} the same packets first.',
    ja: '「{rule}」は\u200b適用されません。\u2028「{by}」が\u200b同じパケットを先に{action}。',
  },
  coveredSame: {
    ko: '‘{rule}’\u00a0규칙은 적용되지\u00a0않으며, 빼도\u00a0결과가\u00a0같습니다.\u2028‘{by}’\u00a0규칙이 같은\u00a0패킷을\u00a0먼저\u00a0{action}.',
    en: '“{rule}” never applies, and removing it changes no result.\u2028“{by}” {action} the same packets first.',
    ja: '「{rule}」は\u200b適用されず、外しても\u200b結果は変わりません。\u2028「{by}」が\u200b同じパケットを先に{action}。',
  },
  allowAll: {
    ko: '‘{rule}’\u00a0규칙은 모든\u00a0출발지,\u00a0목적지,\u00a0서비스를\u00a0허용합니다.\u2028이\u00a0규칙보다\u00a0아래에\u00a0있는\u00a0규칙은 적용되지\u00a0않습니다.',
    en: '“{rule}” allows every source, destination and service.\u2028No rule below it applies.',
    ja: '「{rule}」は\u200bすべての送信元、宛先、サービスを許可します。\u2028このルールより下のルールは\u200b適用されません。',
  },
  actionAllow: { ko: '허용합니다', en: 'allows', ja: '許可します' },
  actionDeny: { ko: '차단합니다', en: 'denies', ja: '拒否します' },
  clean: {
    ko: '점검에서\u00a0발견된\u00a0항목이\u00a0없습니다.',
    en: 'The check found nothing to report.',
    ja: '点検で報告する項目はありません。',
  },
};

module.exports = { COPY };
