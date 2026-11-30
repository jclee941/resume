/**
 * Localized copy of the response header check demo: one entry per check plus the interface text.
 * @module cards/lab-headers-copy
 */

/** @typedef {import('./lab-common').LabCopy} LabCopy */

/**
 * @typedef {Object} HeaderCheckCopy
 * @property {string} id - Check id, shared with the engine and the DOM contract.
 * @property {string} header - Header names shown in the row; Latin technical tokens.
 * @property {LabCopy} prevents - One sentence on what the control prevents.
 */

/** @type {HeaderCheckCopy[]} */
const CHECKS = [
  {
    id: 'csp-default',
    header: "Content-Security-Policy: default-src 'none'",
    prevents: {
      ko: '이름으로\u00a0허용하지\u00a0않은\u00a0리소스를 기본적으로\u00a0모두\u00a0차단합니다.',
      en: 'Blocks every resource type that the policy does not allow by name.',
      ja: '名前で許可していないリソースを、既定ですべて遮断します。',
    },
  },
  {
    id: 'csp-nonce',
    header: 'Content-Security-Policy: script-src nonce',
    prevents: {
      ko: 'nonce가\u00a0맞는\u00a0스크립트만\u00a0실행하므로, 끼워\u00a0넣은\u00a0스크립트는\u00a0실행되지\u00a0않습니다. nonce는\u00a0응답마다\u00a0바뀝니다.',
      en: 'Only scripts that carry the per-response nonce run, so injected scripts do not.',
      ja: '挿入されたスクリプトは、nonce\u00a0が一致しないので動きません。nonce\u00a0は応答ごとに変わります。',
    },
  },
  {
    id: 'csp-strict-dynamic',
    header: "Content-Security-Policy: script-src 'strict-dynamic'",
    prevents: {
      ko: 'nonce가\u00a0있는\u00a0스크립트는 다른\u00a0스크립트를\u00a0불러올\u00a0수\u00a0있습니다. 호스트\u00a0허용\u00a0목록에는\u00a0기대지\u00a0않습니다.',
      en: 'Trusts scripts that a nonced script loads and does not rely on a host allow list.',
      ja: 'nonce\u00a0付きスクリプトは\u200b他のスクリプトを読み込めます。ホスト許可リストには頼りません。',
    },
  },
  {
    id: 'frame-ancestors',
    header: 'Content-Security-Policy: frame-ancestors, X-Frame-Options',
    prevents: {
      ko: '다른\u00a0사이트가\u00a0이\u00a0페이지를\u00a0프레임에\u00a0넣어 클릭을\u00a0가로채는\u00a0공격을\u00a0막습니다.',
      en: 'Stops other sites from embedding this page in a frame to capture clicks.',
      ja: '他のサイトがこのページを\u200bフレームに埋め込んで\u200bクリックを横取りする攻撃を防ぎます。',
    },
  },
  {
    id: 'hsts',
    header: 'Strict-Transport-Security',
    prevents: {
      ko: '브라우저가\u00a0이\u00a0사이트에 HTTPS로만\u00a0접속하도록\u00a0기억하게\u00a0합니다.',
      en: 'Tells the browser to reach this site over HTTPS only.',
      ja: 'ブラウザーに、このサイトへは HTTPS\u00a0だけで接続するよう記憶させます。',
    },
  },
  {
    id: 'nosniff',
    header: 'X-Content-Type-Options',
    prevents: {
      ko: '브라우저가 선언된\u00a0콘텐츠\u00a0유형과\u00a0다른\u00a0형식으로 추측해\u00a0해석하는\u00a0동작을\u00a0막습니다.',
      en: 'Stops the browser from guessing a content type that differs from the declared one.',
      ja: 'ブラウザーがコンテンツタイプを推測して、宣言と異なる形式で解釈するのを防ぎます。',
    },
  },
  {
    id: 'referrer',
    header: 'Referrer-Policy',
    prevents: {
      ko: '다른\u00a0사이트로\u00a0이동할\u00a0때 이전\u00a0주소를\u00a0어디까지\u00a0보낼지\u00a0정합니다.',
      en: 'Sets how much of this page address is sent along when a visitor leaves for another site.',
      ja: '他のサイトへ移動するときに、参照元をどこまで送るかを決めます。',
    },
  },
  {
    id: 'cross-origin',
    header: 'Cross-Origin-Opener-Policy, Cross-Origin-Resource-Policy',
    prevents: {
      ko: '다른\u00a0출처의\u00a0창과\u00a0문서가 이\u00a0페이지의\u00a0창과\u00a0리소스에 접근하는\u00a0것을\u00a0막습니다.',
      en: 'Keeps windows and documents from other origins away from this page window and resources.',
      ja: '他のオリジンのウィンドウや文書が、このページのウィンドウとリソースに\u200b触れるのを制限します。',
    },
  },
  {
    id: 'permissions',
    header: 'Permissions-Policy',
    prevents: {
      ko: '이\u00a0페이지에서 카메라와\u00a0위치\u00a0정보를 쓰지\u00a0못하게\u00a0합니다.',
      en: 'Turns off browser features such as the camera and location for this page.',
      ja: 'このページで\u200bカメラや位置情報を\u200b使えないようにします。',
    },
  },
  {
    id: 'rate-limit',
    header: 'X-RateLimit-Limit, X-RateLimit-Remaining',
    prevents: {
      ko: '한\u00a0클라이언트의\u00a0요청\u00a0수를\u00a0제한하고, 남은\u00a0횟수를\u00a0응답마다\u00a0알려\u00a0줍니다.',
      en: 'Caps the requests from one client and reports the remaining count with each response.',
      ja: 'クライアントごとのリクエスト数を\u200b制限し、残り回数を応答ごとに知らせます。',
    },
  },
];

/** @type {Record<string, LabCopy>} */
const UI = {
  note: {
    ko: '점검은\u00a0버튼을\u00a0누를\u00a0때만\u00a0실행되고, 이\u00a0페이지\u00a0주소로 HEAD\u00a0요청을\u00a0두\u00a0번\u00a0보냅니다.',
    en: 'The check runs only when you press the button and sends two HEAD requests for this page.',
    ja: '点検はボタンを押したときだけ、このページに HEAD\u00a0リクエストを\u00a02\u00a0回送ります。',
  },
  run: { ko: '점검\u00a0실행', en: 'Run check', ja: '点検を実行' },
  busy: { ko: '점검\u00a0중', en: 'Checking', ja: '点検中' },
  again: { ko: '다시\u00a0점검', en: 'Run again', ja: 'もう一度点検' },
  colHeader: { ko: '헤더', en: 'Header', ja: 'ヘッダー' },
  colObserved: { ko: '관측값', en: 'Observed', ja: '観測値' },
  colVerdict: { ko: '판정', en: 'Verdict', ja: '判定' },
  colPrevents: { ko: '막는\u00a0것', en: 'What it prevents', ja: '防ぐもの' },
  checkedAt: { ko: '점검\u00a0시각', en: 'Checked at', ja: '点検時刻' },
  raw: { ko: '원본\u00a0헤더\u00a0보기', en: 'Raw headers', ja: '生ヘッダーを表示' },
  rawTitle: {
    ko: '첫\u00a0번째\u00a0응답의\u00a0헤더',
    en: 'Headers of the first response',
    ja: '1\u00a0回目の応答のヘッダー',
  },
  ok: { ko: '충족', en: 'Met', ja: '充足' },
  weak: { ko: '미흡', en: 'Weak', ja: '不十分' },
  missing: { ko: '없음', en: 'Missing', ja: 'なし' },
  limited: {
    ko: '요청\u00a0한도에\u00a0도달했습니다. {n}초\u00a0뒤에\u00a0다시\u00a0실행하세요.',
    en: 'Request limit reached. Run again in {n} seconds.',
    ja: 'リクエスト上限に達しました。{n}\u00a0秒後にもう一度実行してください。',
  },
  limitedUnknown: {
    ko: '요청\u00a0한도에\u00a0도달했습니다. 잠시\u00a0뒤에\u00a0다시\u00a0실행하세요.',
    en: 'Request limit reached. Run again in a moment.',
    ja: 'リクエスト上限に達しました。しばらくしてから\u200bもう一度実行してください。',
  },
  failedNetwork: {
    ko: '요청을\u00a0끝내지\u00a0못했습니다. 네트워크를\u00a0확인한\u00a0뒤 다시\u00a0실행하세요.',
    en: 'The request did not complete. Check the network and run again.',
    ja: 'リクエストが完了しませんでした。ネットワークを確認してから\u200bもう一度実行してください。',
  },
  failedDeadline: {
    ko: '8초\u00a0안에\u00a0응답이\u00a0없어 점검을\u00a0중단했습니다. 잠시\u00a0뒤에\u00a0다시\u00a0실행하세요.',
    en: 'No response within 8 seconds, so the check was stopped. Run again in a moment.',
    ja: '8\u00a0秒以内に応答がなかったため、点検を中断しました。しばらくしてから\u200bもう一度実行してください。',
  },
  failedStatus: {
    ko: '서버\u00a0응답\u00a0상태\u00a0코드는\u00a0{n}입니다. 이\u00a0응답으로는 판정하지\u00a0않았습니다. 잠시\u00a0뒤에\u00a0다시\u00a0실행하세요.',
    en: 'The server answered with status {n}; no verdict was made from it. Run again in a moment.',
    ja: 'サーバーのステータスコードは {n}\u00a0でした。この応答からは判定していません。しばらくしてから\u200bもう一度実行してください。',
  },
};

module.exports = { CHECKS, UI };
