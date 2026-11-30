const { defaultOwnerIdentity, familyNameFirst } = require('../owner-identity');

/**
 * @param {string} html
 * @param {string} downloadName
 * @returns {string} html with the resume PDF links' download name replaced
 */
function setResumeDownloadName(html, downloadName) {
  return html.replace(/<a\b[^>]*\bhref="\/resume\.pdf"[^>]*>/g, (tag) =>
    tag.replace(/\bdownload="[^"]*"/, `download="${downloadName}"`)
  );
}

/**
 * @param {string} html
 * @param {import('../owner-identity').OwnerIdentity} [identity]
 * @returns {string}
 */
function applyJapaneseSections(html, identity = defaultOwnerIdentity()) {
  // Both resume links serve the Korean PDF. Set the name first so the global
  // 이력서 replacement below never rewrites a download attribute.
  const downloadName = `${familyNameFirst(identity.nameEn).split(' ').join('-')}-Resume-KO.pdf`;
  return setResumeDownloadName(html, downloadName)
    .replace(/(<a [^>]*class="nav-link"[^>]*>)경력(<\/a>)/g, '$1経歴$2')
    .replace(/(<a [^>]*class="nav-link"[^>]*>)프로젝트(<\/a>)/g, '$1プロジェクト$2')
    .replace(/(<a [^>]*class="nav-link"[^>]*>)데모(<\/a>)/g, '$1デモ$2')
    .replace(/(<a [^>]*class="nav-link"[^>]*>)기술(<\/a>)/g, '$1スキル$2')
    .replace(/(<a [^>]*class="nav-link"[^>]*>)소개(<\/a>)/g, '$1概要$2')
    .replace(/(<a [^>]*class="nav-link"[^>]*>)연락처(<\/a>)/g, '$1連絡先$2')
    .replace(/aria-label="採用相談 옵션"/g, 'aria-label="採用相談オプション"')
    .replace(/aria-label="이력서 PDF 다운로드"/g, 'aria-label="履歴書PDF（韓国語）ダウンロード"')
    .replace(/>이력서 PDF 다운로드</g, '>履歴書PDF（韓国語）ダウンロード<')
    .replace(/이력서/g, '履歴書')
    .replace(/aria-label="채용(?: 또는 |·)면접 문의하기"/g, 'aria-label="採用・面接お問い合わせ"')
    .replace(/>채용·면접 문의하기</g, '>採用・面接お問い合わせ<')
    .replace(/>바로 본문으로 이동</g, '>メインコンテンツへスキップ<')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)소개(<\/h2>)/g, '$1概要$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)커버레터(<\/h2>)/g, '$1カバーレター$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)경력(<\/h2>)/g, '$1経歴$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)자격증(<\/h2>)/g, '$1資格$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)프로젝트(<\/h2>)/g, '$1プロジェクト$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)데모(<\/h2>)/g, '$1デモ$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)기술(<\/h2>)/g, '$1スキル$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)운영(<\/h2>)/g, '$1運用$2')
    .replace(/(<h2[^>]*class="section-title"[^>]*>)연락처(<\/h2>)/g, '$1連絡先$2')
    .replace(/"addressRegion": "경기도"/g, '"addressRegion": "京畿道"')
    .replace(/"addressLocality": "시흥시"/g, '"addressLocality": "始興市"')
    .replace(/<a href="\/" class="nav-logo"/g, '<a href="/ja/" class="nav-logo"')
    .replace(
      /aria-label="(?:주요 내비게이션|Main navigation)"/g,
      'aria-label="メインナビゲーション"'
    )
    .replace(/aria-label="~\/jclee 홈으로 이동"/g, 'aria-label="~/jclee ホームへ移動"')
    .replace(/메뉴 열기/g, 'メニューを開く')
    .replace(/메뉴 닫기/g, 'メニューを閉じる')
    .replace(/aria-label="언어 선택 \/ Language"/g, 'aria-label="言語選択 / Language"')
    .replace(/aria-label="기술 역량 카드"/g, 'aria-label="スキルカード"')
    .replace(/aria-label="기술 역량 매트릭스"/g, 'aria-label="スキルマトリクス"')
    .replace(/>읽어주셔서 감사합니다\.</g, '>お読みいただきありがとうございます。<')
    .replace(/aria-label="연락처 및 소셜 링크"/g, 'aria-label="連絡先・ソーシャルリンク"')
    .replace(/"name": "홈"/g, '"name": "ホーム"');
}

module.exports = { applyJapaneseSections };
