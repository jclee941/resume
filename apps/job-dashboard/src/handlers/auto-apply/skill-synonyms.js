/**
 * Korean and English names of the same skill. Korean postings write 자동화, 클라우드 or 리눅스
 * where the scoring profile lists automation, cloud or linux, so each group matches as one skill.
 */
const SKILL_SYNONYM_GROUPS = [
  ['security', '보안', '정보보안', '정보보호', 'infosec', 'cybersecurity'],
  ['devops', '데브옵스', 'devsecops'],
  ['cloud', '클라우드', 'aws', 'gcp', 'azure', 'cloudflare'],
  ['linux', '리눅스', 'unix', 'rhel', 'ubuntu', 'centos'],
  ['automation', '자동화', 'python', '파이썬', 'ansible', '앤서블', 'bash', '스크립트'],
  ['siem', '관제', '보안관제', 'soc', 'soar', '로그분석'],
  ['firewall', '방화벽', 'ngfw', 'waf', '웹방화벽'],
  ['fortigate', '포티게이트', 'fortimanager', 'fortinet', '포티넷', 'paloalto', '팔로알토'],
  ['splunk', '스플렁크', 'elk', 'elasticsearch', 'qradar', 'wazuh'],
  ['network', '네트워크', '망분리', '망연계', 'vpn', 'ssl-vpn', 'nac', 'ips', 'ids', 'ddos'],
  ['infrastructure', 'infra', '인프라', '시스템', '서버', 'vmware', 'nsx-t', '온프레미스'],
  ['incident', '침해대응', '침해사고', 'cert', 'csirt', '위협대응', '위협탐지', 'edr', 'ndr'],
  ['endpoint', '엔드포인트', 'dlp', 'drm', 'apt', 'swg', '단말보안', '보안솔루션'],
  ['vulnerability', '취약점', '취약점진단', '모의해킹', 'nuclei', '보안점검'],
  ['iac', 'terraform', '테라폼', 'docker', '도커', 'kubernetes', 'k8s', '쿠버네티스'],
  ['iam', '접근제어', 'active directory', 'sase', 'casb', '제로트러스트', 'zero trust'],
  ['monitoring', '모니터링', 'grafana', 'prometheus', 'loki', '관측성'],
];

/**
 * The configured skills as groups of terms that mean the same skill. A skill listed twice under
 * different names (보안 and security) is one group, so it is counted once.
 * @param {readonly string[]} skills normalized skill names
 * @returns {string[][]}
 */
export function skillTermGroups(skills) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const skill of skills) {
    const group = SKILL_SYNONYM_GROUPS.find((terms) => terms.includes(skill)) ?? [skill];
    groups.set(group[0], group);
  }
  return [...groups.values()];
}
