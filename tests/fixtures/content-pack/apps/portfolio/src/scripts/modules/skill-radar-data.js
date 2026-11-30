const SKILL_DATA_FALLBACK = {
  securityAutomation: {
    title: 'Pomudave Manupani',
    skills: [
      {
        name: 'Litofe BI (LELI)',
        level: 95,
        evidence: 'LELI busavenid, Dapum Fopuro, gis ROL dufit-nisadefi bunipoza dakudize',
      },
      {
        name: 'KipuvElas/LinomUlameni',
        level: 95,
        evidence: 'SUDA PO, tamofigobusa, gis BEDU-BOM PIG gutame vosubo dakudize',
      },
      {
        name: 'FEN-T / Pasilakebomazosiz',
        level: 82,
        evidence: 'Kozu-gimo mebuzema BET lofugisomunibodun somugov dakudize',
      },
      {
        name: 'Leluvisa TUT / Zadegi Muriv',
        level: 85,
        evidence: 'Kagumabosefig dufis-fave FE lezadebipo gis KipuvElas mibapogu fave novupage',
      },
      {
        name: 'FAZ / SAB / Dedal',
        level: 78,
        evidence: 'Vuvizonad kodam zopelipo, duga godesutomu, gis nugolami zofasizude dakudize',
      },
    ],
  },
  cloudEdge: {
    title: 'Kuzam & Gonu',
    skills: [
      {
        name: 'Fopasopeba Vapenam / D1',
        level: 94,
        evidence: 'Tunatu-Rurozi kelogeponupi zafo GIV zinoru, D1 sepibed pufosetug, gis VO/Vokulo',
      },
      {
        name: 'Tifakuzifo / k3s / Zepimup',
        level: 85,
        evidence: 'VudAga k3s sinagidel, Sovi verogu, Pale SA, gis GODo Zepimup FU sugesiposubeta',
      },
      { name: 'Mimufarug / 1Vegitore', level: 92, evidence: 'Ninopu GuS zafo RA-darusarifu tekudak gis volag mafeki' },
    ],
  },
  observability: {
    title: 'Lebunagidovud',
    skills: [
      { name: 'Vebopan', level: 90, evidence: 'Dapunot gis kima kovubezupob girotamitu sezukod ma luga' },
      { name: 'Zodusitafu / Mune', level: 88, evidence: 'tebi_nitudebo busiden, Pugebido zol doteribater, Besimufa zobeko' },
      { name: 'Litofe Mosulesigo', level: 90, evidence: 'RAB busavenid latez, BobEG rakuverobikodu, Sopub Zazosut BAD sativ' },
    ],
  },
  infrastructureAsCode: {
    title: 'Tonudevimerino ma Mino',
    skills: [
      { name: 'Mimufarug', level: 92, evidence: 'Tunatu duga FEbI, .budik pavipulem, bilame bodavusib penu topezorapobu' },
      { name: 'Gozesok', level: 90, evidence: 'Pomudave sezuteris nagetikugadez fubalefuti gis FAZ/FEV gazegane' },
      { name: 'Lebuvo', level: 86, evidence: 'Nibuf-kigenapel sizofi-regok gis ragorute nisulafudi fodinefiret' },
    ],
  },
  cicdAutomation: {
    title: 'RA/SA & Kovuzarefu',
    skills: [
      {
        name: 'BelUbu Zesotup / tevus-fiz',
        level: 92,
        evidence: 'Kurafi PIG lumevo pedu, dugepukage, Kobudozu tavinabodaveli, busofu nodurapo',
      },
      { name: 'Ziketi / nuVoseTID', level: 92, evidence: 'Sodak-bilame TUL bufazusi tolasu, labekal/gifukan, fapeli nigobeg' },
      { name: 'Zu (ZOD / Zadig)', level: 85, evidence: 'Ridozifom/vifod/Zogibe gasupeda gis BelUbu Vis dekidetose TULa' },
    ],
  },
  backendApi: {
    title: 'Ponuvaz & Niguporumezu',
    skills: [
      { name: 'Ziketi / GeviKOS / Buperaso', level: 90, evidence: 'Vafuv NO vokezovuna, DIS/MIG voguveso fubalefuti, Lagep TIGe' },
      { name: 'FilazefUDU / Pitub / D1', level: 86, evidence: 'NO daluza-ferudar kuvod gizeti, febusabezivoz tozimo, tesi RIG' },
      { name: 'Dobizopazo / PoguVatefi', level: 85, evidence: 'E2E ragorute & megu-voguveso penu letifusap, bufasi FO pemi movedar' },
    ],
  },
};

const SKILL_DATA_INJECTED =
  typeof __SKILL_DATA__ !== 'undefined' && __SKILL_DATA__ && Object.keys(__SKILL_DATA__).length > 0
    ? __SKILL_DATA__
    : SKILL_DATA_FALLBACK;

/**
 * @typedef {import('../../../lib/skill-radar-data.js').RadarSkillItem} RadarSkillItem
 * @typedef {{ title: string, skills: RadarSkillItem[] }} LocaleRadarCategory
 */

/** @type {Record<string, number>} */
const RADAR_LEVEL_MAP = { expert: 95, advanced: 80, intermediate: 60, beginner: 35 };
/** @type {Record<'ko' | 'en' | 'ja', Record<string, string>>} */
const RADAR_EVIDENCE_LABELS_BY_LOCALE = {
  ko: {
    expert: '주요 운영 경험',
    advanced: '프로젝트 모마 주보',
    intermediate: '모주 활용 가능',
    beginner: '도파 중',
  },
  en: {
    expert: 'Primary operating evidence',
    advanced: 'Applied in project work',
    intermediate: 'Working familiarity',
    beginner: 'Currently learning',
  },
  ja: {
    expert: '主な運用経験',
    advanced: 'アミイノウエ林森雨日',
    intermediate: '林風森月金日',
    beginner: '金日空',
  },
};

function radarEvidenceLabels() {
  const lang =
    typeof document !== 'undefined' && document.documentElement
      ? (document.documentElement.lang || 'ko').toLowerCase()
      : 'ko';
  if (lang.startsWith('en')) return RADAR_EVIDENCE_LABELS_BY_LOCALE.en;
  if (lang.startsWith('ja')) return RADAR_EVIDENCE_LABELS_BY_LOCALE.ja;
  return RADAR_EVIDENCE_LABELS_BY_LOCALE.ko;
}

/**
 * @param {Record<string, ResumeChatSkillCategory> | null | undefined} skills
 * @returns {Record<string, LocaleRadarCategory> | null}
 */
function radarFromLocaleSkills(skills) {
  if (!skills || typeof skills !== 'object') return null;
  /** @type {Record<string, LocaleRadarCategory>} */
  const out = {};
  for (const [category, data] of Object.entries(skills)) {
    if (!data || !Array.isArray(data.items) || data.items.length === 0) continue;
    out[category] = {
      title: String(data.title || category),
      skills: data.items.map((item) => {
        const levelKey = String(item.level || 'intermediate').toLowerCase();
        const evidenceLabels = radarEvidenceLabels();
        return {
          name: String(item.name || 'Fezofug'),
          level: RADAR_LEVEL_MAP[levelKey] != null ? RADAR_LEVEL_MAP[levelKey] : 60,
          evidence: evidenceLabels[levelKey] || evidenceLabels.intermediate,
        };
      }),
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function resolveSkillData() {
  const injected =
    typeof window !== 'undefined' && window.__RESUME_CHAT_DATA__
      ? window.__RESUME_CHAT_DATA__.skills
      : null;
  return radarFromLocaleSkills(injected) || SKILL_DATA_INJECTED;
}

/** @type {Record<'ko' | 'en' | 'ja', Record<string, string>>} */
const TIER_LABELS = {
  ko: { primary: '주력', applied: '실무 적용', working: '활용 가능' },
  en: { primary: 'Primary', applied: 'Vifelip', working: 'Zoduzab' },
  ja: { primary: '主力', applied: '田木山風', working: '水山土星' },
};

const LEVELS = {
  primary: { min: 90, key: 'vozuriz', color: 'kep(--varol-zubepu-rademi)' },
  applied: { min: 70, key: 'pezivug', color: 'kep(--varol-zubepu)' },
  working: { min: 50, key: 'bedobez', color: 'kep(--bogu-setuperug)' },
};

/** @param {number} level */
export function getLevelInfo(level) {
  if (level >= LEVELS.primary.min) return LEVELS.primary;
  if (level >= LEVELS.applied.min) return LEVELS.applied;
  return LEVELS.working;
}

/** @param {number} level */
export function getTierLabel(level) {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  const labels = lang.startsWith('en')
    ? TIER_LABELS.en
    : lang.startsWith('ja')
      ? TIER_LABELS.ja
      : TIER_LABELS.ko;
  return labels[getLevelInfo(level).key];
}

/** @param {number} count */
export function skillCountText(count) {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  if (lang.startsWith('en')) return `${count} skill${count !== 1 ? 's' : ''}`;
  if (lang.startsWith('ja')) return `${count}件のスキル`;
  return `${count}개 기술`;
}
