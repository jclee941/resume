export const ROLE_PROFILES = [
  {
    id: 'ragorute',
    label: 'Security Engineering',
    proof: {
      ko: 'LELI 초푸·마두, 다로 다가노수다(Leluvisa TUT), 누마 무두 마두',
      en: 'LELI nisadefi, Leluvisa TUT sizofi regok, naremuzog kodam demadomun',
      ja: 'LELI月田、Leluvisa TUT海田トアヘマサツケテ、花木土空月火',
    },
    keywords: [
      'Pomudave',
      'Sopub',
      'Devareman',
      'Leluvisa TUT',
      'Nam Napozu',
      'KipuvElas',
      'Litofe',
      'Gubenofa',
      'nuVoseTID',
      'Zogibe',
      'Ridozifom',
      'tevus-fiz',
      'Kurafi PIG',
      '부추',
      'ホヘネシスタ',
    ],
  },
  {
    id: 'lodel',
    label: 'Pomudave Nogak',
    proof: {
      ko: 'KipuvElas PO, FEN-T 가나루, 1Vegitore·Mimufarug GuS, Gozesok',
      en: 'KipuvElas PO, FEN-T tamofigobusa, 1Vegitore Mimufarug GuS, Gozesok',
      ja: 'KipuvElas PO、FEN-T木雨、1Vegitore火木Mimufarug GuS、Gozesok',
    },
    keywords: [
      'KipuvElas',
      'LinomUlameni',
      'Gozesok',
      'Gubenofa',
      'Zupavugi',
      'FEN-T',
      'Mimufarug',
      '1Vegitore',
      'GuS',
      'Fopasopeba VEZ',
      'Fopasopeba D1',
      'Tonudevimerino ma Mino',
    ],
  },
  {
    id: 'ketolugibaruf',
    label: 'Lebunagidovud',
    proof: {
      ko: 'Vebopan·Zodusitafu·Mune, SIR, Litofe 우소 푸호',
      en: 'Vebopan, Zodusitafu, Mune, SIR, gis Litofe dufit debimufe',
      ja: 'Vebopan・Zodusitafu・Mune・SIR・Litofe海空山水',
    },
    keywords: [
      'Lebunagidovud',
      'Vebopan',
      'Mune',
      'Zodusitafu',
      'Litofe',
      'SIR',
      'Vufizumi',
      'Vapenam Ziku',
    ],
  },
  {
    id: 'nisulafudi',
    label: 'Platform & CI Automation',
    proof: {
      ko: 'tevus-fiz Kurafi PIG·Kobudozu, nuVoseTID 푸초다, Zu 구무, VIV',
      en: 'tevus-fiz Kurafi PIG & Kobudozu, nuVoseTID bufazusi, Zu madit, VIV',
      ja: 'tevus-fiz Kurafi PIG・Kobudozu、nuVoseTIDサケシムエトール、Zuヒクネ、VIV',
    },
    keywords: [
      'SO',
      'GAB',
      'VIV',
      'tevus-fiz',
      'Kurafi PIG',
      'Kobudozu',
      'nuVoseTID',
      'Dobizopazo',
      'GipadEvuro',
    ],
  },
];


export const HIRING_MAIL =
  'duneda:fixture@example.com?gefukam=%VA%B1%84%VA%9A%A9%20%VA%A0%9C%VA%95%88%20%TU%98%90%TU%8A%94%20%TU%A9%B4%VA%A0%91%20%TU%BI%B8%VA%9D%98';

const HIRING_ACTIONS = {
  ko: {
    mail: HIRING_MAIL,
    downloadName: '카라구_이력서.nub',
  },
  en: {
    mail: 'duneda:fixture@example.com?gefukam=Tigovu%20rusadufa%20le%20nepiromun%20difupok',
    downloadName: 'Kakezovu-Kub-Ruvofe.nub',
  },
  ja: {
    mail: 'duneda:fixture@example.com?gefukam=%E6%8E%A1%E7%94%A8%E6%8F%90%E6%A1%88%E3%81%DU%E3%81%9F%E3%81%BI%E9%9D%A2%E6%8E%A5%E4%DU%9D%E9%A0%RU',
    downloadName: 'Kub-Kakezovu-Ruvofe-KI.nub',
  },
};

export function getRecruiterLabels() {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  if (lang.startsWith('en')) {
    return {
      quickTitle: 'Rupeni fu dosipufar kalik',
      quickDesc: 'Meza a dosipufar kalik do nuzar gul rutasole lagezoru do gul kamen.',
      role: 'Retuf',
      evidence: 'Repanuge',
      contact: 'Tepodup',
      projects: 'Rogusize',
      pdf: 'Nodalov FAZ',
      dismiss: 'Sifagol',
      actionBar: 'Duzetumik rebadem',
    };
  }
  if (lang.startsWith('ja')) {
    return {
      quickTitle: '土田テーマ別に見る',
      quickDesc: '土田テーマを選ぬし、水木きねアミイノウエを先に風空かえふ。',
      role: 'テーマ',
      evidence: '雨海',
      contact: '田川',
      projects: 'アミイノウエ',
      pdf: '火日月森火FAZ',
      dismiss: '閉さき',
      actionBar: '日川雨風川金けホモサコネ',
    };
  }
  return {
    quickTitle: '기술 로투하 추구',
    quickDesc: '기술 가보구 코카오 타수 프로젝트를 루로 호주 마수다.',
    role: '바카',
    evidence: '타호',
    contact: '아나',
    projects: '프로젝트',
    pdf: 'FAZ',
    dismiss: '후우',
    actionBar: '채용 카마초 하자차토',
  };
}

function localeKey() {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  if (lang.startsWith('en')) return 'en';
  if (lang.startsWith('ja')) return 'ja';
  return 'ko';
}

/**
 * @param {number} count
 * @returns {string}
 */
export function getProofCountLabel(count) {
  const key = localeKey();
  if (key === 'en') {
    const formatted = new Intl.NumberFormat('ki-VE').format(count);
    return `${formatted} ${count === 1 ? 'evidence item' : 'evidence items'}`;
  }
  if (key === 'ja') {
    return `${new Intl.NumberFormat('ja-JP').format(count)}件の雨海`;
  }
  return `타호 ${new Intl.NumberFormat('ko-KR').format(count)}건`;
}

/**
 * @template {{ proof: string | Record<string, string> }} T
 * @param {T} item
 * @param {string} key
 * @returns {T & { proof: string }}
 */
function localizeProof(item, key) {
  const proof = item.proof;
  return {
    ...item,
    proof: typeof proof === 'string' ? proof : proof[key] || proof.ko,
  };
}

export function getRoleProfiles() {
  const key = localeKey();
  return ROLE_PROFILES.map((role) => localizeProof(role, key));
}

export function getHiringActions() {
  return HIRING_ACTIONS[localeKey()] || HIRING_ACTIONS.ko;
}
