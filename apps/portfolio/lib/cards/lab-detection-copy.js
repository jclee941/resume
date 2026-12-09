/**
 * Localized copy of the detection rule tuning demo. Technical tokens stay in Latin script.
 * @module cards/lab-detection-copy
 */

/** @typedef {import('./lab-common').LabCopy} LabCopy */

/**
 * @param {string} ko
 * @param {string} en
 * @param {string} ja
 * @returns {LabCopy}
 */
const copy = (ko, en, ja) => ({ ko, en, ja });

module.exports = {
  controls: {
    preset: copy('프리셋', 'Preset', 'プリセット'),
    threshold: copy('경보\u00a0임계값', 'Alert threshold', 'アラートのしきい値'),
    window: copy('시간\u00a0창\u00a0(분)', 'Time window (min)', '時間幅（分）'),
    mode: copy('집계\u00a0방식', 'Count mode', '集計方式'),
    exception: copy(
      '서비스\u00a0계정\u00a0예외\u2028(svc-batch)',
      'Service\u00a0account\u00a0exception\u2028(svc-batch)',
      'サービスアカウントの除外\u2028(svc-batch)'
    ),
    suppression: copy(
      '반복\u00a0경보\u00a0억제\u2028(30분)',
      'Repeat-alert\u00a0suppression\u2028(30\u00a0min)',
      '繰り返しアラートの抑制\u2028(30分)'
    ),
  },
  axisHeader: {
    source: copy('출발지 · 활동', 'Source · Activity', '送信元・活動'),
    verdict: copy('판정', 'Verdict', '判定'),
  },
  legendItems: {
    fail: copy('실패', 'Failure', '失敗'),
    ok: copy('성공', 'Success', '成功'),
    bucket: copy('조건\u00a0충족\u00a0창', 'Triggered\u00a0window', '条件一致幅'),
    alert: copy('경보\u00a0발송', 'Sent\u00a0alert', 'アラート送信'),
    unit: copy('가로축:\u00a0분', 'Axis:\u00a0minutes', '横軸:\u00a0分'),
  },
  /** @type {Record<string, LabCopy>} */
  presets: {
    default: copy('기본값', 'Default', '初期値'),
    spray: copy('스프레이\u00a0탐지', 'Spray detection', 'スプレー検知'),
    wide: copy('넓은\u00a0시간\u00a0창', 'Wide window', '広い時間幅'),
  },
  /** @type {Record<string, LabCopy>} */
  modes: {
    count: copy('실패\u00a0횟수', 'Failures', '失敗回数'),
    distinct: copy('계정\u00a0수', 'Accounts', 'アカウント数'),
  },
  sourcesLabel: copy('인증 기록의 출발지 여섯 곳', 'Six log sources', 'ログの送信元6件'),
  /** @type {Record<string, LabCopy>} */
  truth: {
    attack: copy('정답:\u00a0공격', 'Ground truth: Attack', '正解:\u00a0攻撃'),
    benign: copy(
      '정답:\u00a0정상\u00a0활동',
      'Ground truth: Normal activity',
      '正解:\u00a0正常な操作'
    ),
  },
  /** @type {Record<string, LabCopy>} */
  outcomes: {
    detected: copy('탐지', 'Detected', '検知'),
    missed: copy('놓침', 'Missed', '見逃し'),
    'false-alert': copy('오탐', 'False alert', '誤検知'),
    quiet: copy('경보\u00a0없음', 'Quiet', 'アラートなし'),
  },
  /** @type {Record<string, LabCopy>} */
  activity: {
    brute: copy(
      '한\u00a0계정(admin)에\u00a0대한\u00a0무차별\u00a0대입',
      'Brute force on one account (admin)',
      '1つのアカウント\u200b（admin）への総当たり'
    ),
    spray: copy(
      '계정\u00a020개에\u00a0대한\u00a0패스워드\u00a0스프레이',
      'Password spraying across 20 accounts',
      '20個のアカウントへのパスワードスプレー'
    ),
    slow: copy(
      '한\u00a0계정(backup-admin)에 6분마다\u00a0한\u00a0번 시도하는\u00a0저속\u00a0공격',
      'Low and slow on one account (backup-admin), one attempt every 6 minutes',
      '1つのアカウント\u200b（backup-admin）に\u200b6分ごとに1回試す低速な攻撃'
    ),
    typo: copy(
      '비밀번호\u00a0오타\u00a03회\u00a0뒤\u00a0로그인\u00a0성공',
      'Three mistyped passwords, then a successful login',
      'パスワードの入力ミス3回の後に\u200bログイン成功'
    ),
    svc: copy(
      '만료된\u00a0서비스\u00a0계정(svc-batch)이 5분마다\u00a0실패',
      'Expired service account (svc-batch) failing every 5 minutes',
      '期限切れのサービスアカウント\u200b（svc-batch）が\u200b5分ごとに失敗'
    ),
    nat: copy(
      '사무실\u00a0NAT\u00a0주소에서 계정\u00a08개가\u00a0한\u00a0번씩\u00a0실패한\u00a0뒤\u00a0성공',
      'Office NAT address: 8 accounts each fail once, then succeed',
      'オフィスのNATアドレスで\u200b8つのアカウントが\u200b1回ずつ失敗した後に成功'
    ),
  },
  legend: copy(
    '가로축은\u00a0분입니다. 세로선은\u00a0실패, 작은\u00a0사각형은\u00a0성공, 음영은\u00a0경보\u00a0조건을\u00a0넘은\u00a0시간\u00a0창, 머리가\u00a0달린\u00a0선은\u00a0경보\u00a0발송\u00a0시점입니다.',
    'The axis is in minutes. A vertical line is a failure, a small square is a success, shading marks a window that met the rule, and a headed line is a sent alert.',
    '横軸は分です。縦線は失敗、小さな四角は成功、網掛けは条件を満たした時間幅、頭の付いた線はアラートの送信時点です。'
  ),
  /**
   * The summary is three sentences, each chosen by its count so a zero or a single item reads
   * naturally: `{detected}`, `{missed}`, `{total}`, `{false}` and `{alerts}` are filled in.
   * @type {Record<string, LabCopy>}
   */
  summary: {
    'attacks-all': copy(
      '공격\u00a0{total}건을\u00a0모두\u00a0탐지했습니다.',
      'The rule detected all {total}\u00a0attacks.',
      '攻撃{total}件をすべて検知しました。'
    ),
    'attacks-none': copy(
      '공격\u00a0{total}건을\u00a0모두\u00a0놓쳤습니다.',
      'The rule missed all {total}\u00a0attacks.',
      '攻撃{total}件をすべて見逃しました。'
    ),
    'attacks-some': copy(
      '공격\u00a0{total}건\u00a0중\u00a0{detected}건을\u00a0탐지하고 {missed}건을\u00a0놓쳤습니다.',
      'The rule detected {detected} of the {total}\u00a0attacks and missed\u00a0{missed}.',
      '攻撃{total}件のうち{detected}件を検知し、{missed}件を見逃しました。'
    ),
    'false-zero': copy(
      '정상\u00a0활동에서는 오탐이\u00a0없었습니다.',
      'No normal activity raised an alert.',
      '正常な操作の誤検知はありません。'
    ),
    'false-one': copy(
      '정상\u00a0활동에서 오탐이\u00a01건\u00a0있었습니다.',
      'Normal activity raised one\u00a0false\u00a0alert.',
      '正常な操作の誤検知は1件です。'
    ),
    'false-many': copy(
      '정상\u00a0활동에서 오탐이\u00a0{false}건\u00a0있었습니다.',
      'Normal activity raised {false}\u00a0false\u00a0alerts.',
      '正常な操作の誤検知は{false}件です。'
    ),
    'alerts-zero': copy(
      '보낸\u00a0경보는\u00a0없습니다.',
      'No alert was sent.',
      'アラートの送信はありません。'
    ),
    'alerts-one': copy(
      '보낸\u00a0경보는\u00a01건입니다.',
      'One alert was sent.',
      'アラートの送信は1件です。'
    ),
    'alerts-many': copy(
      '보낸\u00a0경보는\u00a0모두\u00a0{alerts}건입니다.',
      '{alerts}\u00a0alerts were sent in total.',
      'アラートの送信は合計{alerts}件です。'
    ),
  },
  splLabel: copy('같은\u00a0규칙의\u00a0SPL', 'The same rule as SPL', '同じルールのSPL'),
  rulesLink: copy(
    '실제 탐지 룰 보기',
    'View the published detection rules',
    '実際の検知ルールを見る'
  ),
  newTab: copy('(새 탭)', '(opens in a new tab)', '（新しいタブで開く）'),
};
