/**
 * Default policy and sample packets of the firewall demo. The renderer writes them into the
 * markup; the browser module reads them back from there.
 * @module cards/lab-firewall-policy
 */

/** @typedef {import('./lab-common').LabCopy} LabCopy */
/**
 * @typedef {Object} PolicyRule
 * @property {string} id
 * @property {string} source
 * @property {string} destination
 * @property {'any' | 'tcp' | 'udp' | 'icmp'} protocol
 * @property {number[]} ports
 * @property {'allow' | 'deny'} action
 * @property {boolean} enabled
 * @property {LabCopy} name
 */
/**
 * @typedef {Object} SamplePacket
 * @property {string} id
 * @property {string} source
 * @property {string} destination
 * @property {'tcp' | 'udp' | 'icmp'} protocol
 * @property {number} port
 * @property {LabCopy} from - Where the packet starts: the first line of its option.
 * @property {LabCopy} to - Where it goes: the second line, after an arrow.
 */

/** @type {PolicyRule[]} */
const RULES = [
  {
    id: 'block-threat',
    source: '198.51.100.0/24',
    destination: 'any',
    protocol: 'any',
    ports: [],
    action: 'deny',
    enabled: true,
    name: {
      ko: '위협\u00a0IP\u00a0대역\u00a0차단',
      en: 'Block threat\u00a0range',
      ja: '脅威IP帯域を拒否',
    },
  },
  {
    id: 'web-https',
    source: 'any',
    destination: '10.10.10.10/32',
    protocol: 'tcp',
    ports: [443],
    action: 'allow',
    enabled: true,
    name: {
      ko: '외부 →\u00a0웹\u00a0서버\u00a0HTTPS',
      en: 'Internet to\u00a0web\u00a0server, HTTPS',
      ja: '外部 →\u00a0Webサーバー\u00a0HTTPS',
    },
  },
  {
    id: 'mgmt-ssh',
    source: '10.99.0.0/24',
    destination: '10.30.0.0/24',
    protocol: 'tcp',
    ports: [22],
    action: 'allow',
    enabled: true,
    name: {
      ko: '관리망 →\u00a0서버\u00a0SSH',
      en: 'Management to\u00a0servers, SSH',
      ja: '管理網 →\u00a0サーバー\u00a0SSH',
    },
  },
  {
    id: 'users-servers-deny',
    source: '10.20.0.0/16',
    destination: '10.30.0.0/24',
    protocol: 'any',
    ports: [],
    action: 'deny',
    enabled: true,
    name: {
      ko: '사용자망 →\u00a0서버망\u00a0차단',
      en: 'Users to\u00a0servers, deny',
      ja: 'ユーザー網 →\u00a0サーバー網を拒否',
    },
  },
  {
    id: 'dev-ssh',
    source: '10.20.5.0/24',
    destination: '10.30.0.0/24',
    protocol: 'tcp',
    ports: [22],
    action: 'allow',
    enabled: true,
    name: {
      ko: '개발\u00a0단말 →\u00a0서버\u00a0SSH',
      en: 'Developer\u00a0hosts to\u00a0servers, SSH',
      ja: '開発端末 →\u00a0サーバー\u00a0SSH',
    },
  },
  {
    id: 'users-web',
    source: '10.20.0.0/16',
    destination: 'any',
    protocol: 'tcp',
    ports: [80, 443],
    action: 'allow',
    enabled: true,
    name: {
      ko: '사용자망 →\u00a0인터넷\u00a0웹',
      en: 'Users to\u00a0internet, web',
      ja: 'ユーザー網 →\u00a0インターネット\u00a0Web',
    },
  },
  {
    id: 'temp-any',
    source: 'any',
    destination: 'any',
    protocol: 'any',
    ports: [],
    action: 'allow',
    enabled: false,
    name: { ko: '임시\u00a0전체\u00a0허용', en: 'Temporary allow\u00a0all', ja: '一時的な全許可' },
  },
];

/** @type {LabCopy} */
const IMPLICIT_NAME = { ko: '암묵적\u00a0차단', en: 'Implicit\u00a0deny', ja: '暗黙の拒否' };

/** @type {SamplePacket[]} */
const SAMPLES = [
  {
    id: 'ext-web',
    source: '203.0.113.50',
    destination: '10.10.10.10',
    protocol: 'tcp',
    port: 443,
    from: { ko: '외부', en: 'Internet', ja: '外部' },
    to: { ko: '웹\u00a0서버', en: 'web server', ja: 'Webサーバー' },
  },
  {
    id: 'threat-web',
    source: '198.51.100.23',
    destination: '10.10.10.10',
    protocol: 'tcp',
    port: 443,
    from: { ko: '위협\u00a0IP', en: 'Threat IP', ja: '脅威IP' },
    to: { ko: '웹\u00a0서버', en: 'web server', ja: 'Webサーバー' },
  },
  {
    id: 'user-internet',
    source: '10.20.3.15',
    destination: '203.0.113.80',
    protocol: 'tcp',
    port: 443,
    from: { ko: '사용자', en: 'User', ja: 'ユーザー' },
    to: { ko: '인터넷', en: 'internet', ja: 'インターネット' },
  },
  {
    id: 'dev-server-ssh',
    source: '10.20.5.14',
    destination: '10.30.0.21',
    protocol: 'tcp',
    port: 22,
    from: { ko: '개발\u00a0단말', en: 'Developer PC', ja: '開発端末' },
    to: { ko: '서버\u00a0SSH', en: 'server, SSH', ja: 'サーバー\u00a0SSH' },
  },
  {
    id: 'ext-db',
    source: '203.0.113.50',
    destination: '10.30.0.20',
    protocol: 'tcp',
    port: 3306,
    from: { ko: '외부', en: 'Internet', ja: '外部' },
    to: { ko: 'DB\u00a0서버', en: 'database', ja: 'DBサーバー' },
  },
  {
    id: 'mgmt-server-ssh',
    source: '10.99.0.5',
    destination: '10.30.0.21',
    protocol: 'tcp',
    port: 22,
    from: { ko: '관리망', en: 'Management', ja: '管理網' },
    to: { ko: '서버\u00a0SSH', en: 'server, SSH', ja: 'サーバー\u00a0SSH' },
  },
];

module.exports = { RULES, IMPLICIT_NAME, SAMPLES };
