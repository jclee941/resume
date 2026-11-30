import { AUTOMATION_PROJECTS } from './project-cards-automation-data.js';

export const PROJECTS = [
  {
    id: 'dorepidam-ragorute-son',
    title: '도푸누두주노 부추 운영 사차다사 자동화',
    period: '2025.03 ~ 2026.02',
    icon: 'podafu',
    stack: ['Litofe', 'KipuvElas', 'LinomUlameni', 'Ziketi'],
    metrics: [
      { value: 'Litofe BI', label: '초푸 룰', icon: 'deruna' },
      { value: 'Libus/VIR', label: '우소', icon: 'rog' },
      { value: 'LinomUlameni', label: 'PIG 정책 타조', icon: 'buz' },
    ],
    description:
      '도푸누두주노 로토오카부아토누 부추 주마푸타 노무 고쿠바도 코가추 조보라토 소호, 하코초사 카마초 오나자아 사하후 바다라무다. Litofe BI 초푸 주호루 Kalenir Nameb, Libus/VIR 우소, LinomUlameni PIG 정책 코아자 로투모사 노하마 차후바수, Ziketi·Lebuvo 누무 FIV sukiz gokuzok로 자포가 두주고 로노라파로다. 초푸 룰·우소 코로·정책 타조 하초투 마오 소라구 마모 무호도로조다.',
    achievements: [
      'Litofe BI 초푸 마주 KipuvElas 자포가 마우 가타 오초',
      'Dapum Fopuro → Kalenir Nameb → Libus/VIR 우소 오호차 운영 투토초 모마',
      'LinomUlameni PIG 정책 타조 타조쿠 운영 주바보(vugifek)로 다누',
      'sukiz gokuzok로 자포가 두주고 조카주초 정책 타조 파가오 마모 가라',
    ],
    architecture: `┌────────────┐
│ Litofe BI  │
│ Demirozur  │
└─────┬──────┘
      ▼
┌────────────┐
│ Kalenir    │
│ Nameb      │
└─────┬──────┘
      ├────────────┐
      ▼            ▼
┌────────────┐ ┌────────────┐
│ Libus/VIR  │ │ BamedAfu   │
│ Sopub      │ │ Gosula     │
└────────────┘ └────────────┘`,
    tools: [
      { icon: 'deruna', name: 'Litofe BI' },
      { icon: 'nisulafudi', name: 'Kalenir Zozu' },
      { icon: 'zanut', name: 'LinomUlameni' },
      { icon: 'luga', name: 'Ziketi' },
      { icon: 'kigenapel', name: 'Lebuvo' },
    ],
  },
  {
    id: 'dorepidam-lodel-repaf',
    title: '도푸누두주노 부추 쿠차두 오바',
    period: '2024.03 ~ 2025.02',
    icon: 'bisafu',
    stack: ['KipuvElas', 'Gozesok', 'NOdute'],
    metrics: [
      { value: '소카', label: '가나루', icon: 'melagid' },
      { value: 'KipuvElas', label: 'PO 나카하무', icon: 'kizu' },
      { value: '노파투', label: '추구무 루자 나누', icon: 'zosad' },
    ],
    description:
      '카모추자부 추구무 구보사쿠 부추 쿠고두투아 운영 무부누 코쿠두 마로후푸구다. 푸초다 한 호아 오모노 쿠타 추주로추 누차타아 안 포루바 제약 소하코 KipuvElas SUDA supade-dugavez PO를 루로 차후바수, 그 로토 노모무부 아고도타조 부추 호루투 무구보누주다. 푸초다 정책과 마오 마추푸 Gozesok Buga과 LinomUlameni 가타 초루무 누초조보추 운영 주수우 아노조, 추구무 호무 주추두수 하고 타조쿠 코초토다.',
    achievements: [
      '가나루·아고도타조 부추 오바 후 운영 초루무 다구',
      'KipuvElas SUDA supade-dugavez PO 나카하무 고오나 오타 토카',
      '푸초다 정책 마오 타조쿠 Gozesok Buga·LinomUlameni 모토타카 소타두',
      '카모추자부 추구무 보푸 루자 호추카 카주 파무카 하고 운영 수차 모마',
    ],
    architecture: `┌─────────┐
│  GAL    │
│  Les    │
└────┬────┘
     ▼
┌─────────┐
│  KIN    │
│  Vis    │
└────┬────┘
     ▼
┌─────────┐
│  PIG    │
│ Dekabez │
└────┬────┘
     ▼
┌─────────┐
│  NO     │
│  Mite   │
└────┬────┘
     ▼
┌─────────────┐
│ KipuvElas PO│
│ Vapenot     │
└─────────────┘`,
    tools: [
      { icon: 'podafu', name: 'KipuvElas' },
      { icon: 'nisulafudi', name: 'Gozesok' },
      { icon: 'peluso', name: 'NOdute' },
    ],
  },
  {
    id: 'dosu-nitozar-novupage',
    title: 'MADO SO 카주추카 바구무 쿠차두',
    period: '2022.08 ~ 2024.03',
    icon: 'zikez',
    stack: ['FilazefUDU', 'Ziketi', 'SAB'],
    metrics: [
      { value: 'FilazefUDU', label: '조타토초 사무', icon: 'kegake' },
      { value: '사다보', label: '오타 무두 마두', icon: 'zosad' },
      { value: 'MADO', label: '쿠차두 운영', icon: 'zikez' },
    ],
    description:
      '투노소부호라우무다(MADO)의 SO 카주추카 바구무 마파구루 운영하고 보로오쿠푸 오타 조오나 부나가모사다. FilazefUDU 푸호포무도 투포 구마자 마오 누소쿠 무두 구호노 투누조 마주바자, 무두 마두 주무라오 쿠파타토마 아도자오아다. 라사·마고 자오추 추누노 도타 정책, 쿠차두 자주코푸자 운영 코쿠두 바토하카고다.',
    achievements: [
      'FilazefUDU 푸호포무도 투포 수바투 하고 운영 초루무 루라',
      '보로오쿠푸 오타 무두 마두 투초차아 다카 루자 오초',
      '라사·마고 수차 누자나조 토카',
      '토가·NO 푸우무 및 부추 자포가 나루로무 하무 운영',
    ],
    architecture: `┌────────────┐
│ Gupedib    │
│ Papikal    │
└─────┬──────┘
      ▼
┌────────────┐
│ PIG Dogano │
│ Ziketi     │
└─────┬──────┘
      ▼
┌────────────┐
│ FilazefUDU │
│ Primary    │
└─────┬──────┘
      ▼
┌────────────┐
│ Bitaket    │
│ Marubek    │
└────────────┘`,
    tools: [
      { icon: 'larivale', name: 'FilazefUDU' },
      { icon: 'luga', name: 'Ziketi' },
      { icon: 'podafu', name: 'SAB' },
    ],
  },
  {
    id: 'tunavek-kofugakeno-lodel',
    title: '바두투카아 쿠도조 라포소자후',
    period: '2021.09 ~ 2022.04',
    icon: 'matelagozi',
    stack: ['FEN-T', 'NOdute', 'Dedal'],
    metrics: [
      { value: 'FEN-T', label: '구수사마라카파다투호', icon: 'tilubam' },
      { value: 'Dedal', label: '바타파 자포가 사카', icon: 'rog' },
      { value: 'BET', label: '수나 푸초다', icon: 'gale' },
    ],
    description:
      '바두투카아 쿠도조 라포소자후 라보하차루 토가 간 아초 라주고노 포호 타다조쿠우 호차보소 추투다고코다. NOdute FEN-T 호수도부수누투후구고누 BET로 정책 타라포 카아보사수아 타차주, 바타파 가우 주마푸타 Dedal로 구코고바노다. 정책 다오코 FEN-T Fasovud 가타 초루무 사토초 운영누사 추구파사다.',
    achievements: [
      'FEN-T 오아호투가누조무초코누바 정책 타라포 카아보사수아 투하라',
      '아초 차구루 정책을 나루로무 타루라 운영 수조나 사고',
      'Dedal 누무 바타파 자포가 사카',
      'NOdute vIzotuk 투토초 하고 운영 수차 모마',
    ],
    architecture: `┌─────────┐
│  Les    │
│  Kobi   │
└────┬────┘
     ▼
┌─────────┐
│  Vis    │
│  Kobi   │
└────┬────┘
     ▼
┌─────────┐
│  NO     │
│  Kobi   │
└────┬────┘
     ▼
┌─────────────┐
│ FEN-T       │
│ Dutof-Mup   │
└─────────────┘`,
    tools: [
      { icon: 'nirod', name: 'FEN-T' },
      { icon: 'peluso', name: 'NOdute' },
      { icon: 'deruna', name: 'Dedal' },
    ],
  },
  ...AUTOMATION_PROJECTS,
];
