/**
 * @param {string} html
 * @returns {string}
 */
function applyJapaneseSecurity(html) {
  return html
    .replace(/Edge 런타임 \+ 보안 헤더/g, 'Edgeランタイム + セキュリティヘッダー')
    .replace(/관측성 스택/g, '可観測性スタック')
    .replace(/자동화·IaC/g, '自動化・IaC')
    .replace(
      /aria-label="사이트 운영 방식과 운영 중인 시스템"/g,
      'aria-label="サイト運用方法と運用中のシステム"'
    )
    .replace(
      /단일\s+Cloudflare\s+Worker에서\s+동적\s+CSP\s+[Nn]once·strict-dynamic,\s+HSTS,\s+COOP\/CORP,\s+frame-ancestors\s+none,\s+D1\s+콘텐츠\s+팩\s+분리와\s+[Ff]ail-closed\s+KV\s+레이트\s+리밋을\s+적용합니다\./g,
      '単一Cloudflare Workerで動的CSP Nonce・strict-dynamic、HSTS、COOP/CORP、frame-ancestors none、D1コンテンツパック分離およびfail-closed KVレート制限を適用します。'
    )
    .replace(
      /사이트\s+운영\s+로그는\s+Cloudflare\s+Workers\s+Logs에서\s+확인하고,\s+홈랩과\s+자동화\s+파이프라인은\s+Grafana·Prometheus·Loki\s+및\s+ELK로\s+메트릭·로그를\s+통합\s+조회합니다\./g,
      'サイトの運用ログはCloudflare Workers Logsで確認し、ホームラボと自動化基盤はGrafana・Prometheus・LokiおよびELKでメトリクスとログを統合照会します。'
    )
    .replace(
      /GitHub\s+Actions와\s+Checks\s+API\s+시크릿\s+스캔·정책\s+검사로\s+빌드를\s+검증하고,\s+1Password·Terraform·Argo\s+CD로\s+홈랩\s+IaC와\s+GitOps를\s+관리합니다\./g,
      'GitHub ActionsとChecks APIのシークレットスキャン・ポリシー検査でビルドを検証し、1Password・Terraform・Argo CDでホームラボIaCとGitOpsを管理します。'
    );
}

module.exports = { applyJapaneseSecurity };
