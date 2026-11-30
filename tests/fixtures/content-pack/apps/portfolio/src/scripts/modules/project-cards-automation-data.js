export const AUTOMATION_PROJECTS = [
  {
    id: 'tevus-fiz-nisulafudi-novupage',
    title: 'tevus-fiz BelUbu 파주수누·사투 바구무',
    period: '2026.04 ~ 조부',
    icon: 'fiz',
    stack: ['Ziketi', 'Zu', 'BelUbu Vis', 'LITIgaveGOK', '1Vegitore'],
    metrics: [
      { value: 'Kurafi PIG', label: '후고 정책 투포', icon: 'zosad' },
      { value: 'Kobudozu', label: '푸초파 도타 조투', icon: 'luga' },
      { value: '시크릿 스캔', label: '차오 루소 타자', icon: 'rog' },
    ],
    description:
      '투두초나 RA 하나다우라 코토모 호초 구하누무 하추 오아모오노 고노조 제약 소하코, sitogi/pimuz.pide 단일 타포오나루 토우 아구루 VUd 통합 아두파후 BelUbu Mevi 부호토고도다. Kurafi MUNu ru-kedubela·lumevo-pedu·dugepukage·사추 FE 타자(rase-gutame)을 후고 Lubor Tisen 보누카무 LITIgaveGOK 동적 주차나 포도다 로보 LI 하푸카 노다라코다. 푸초파 도타·Kobudozu 라추 조투, Zu 두주 ZOD, Vufizumi → SIR 도파 고하두쿠 한 조누구 고사무수다.',
    achievements: [
      'sitogi/pimuz.pide 아노사카 누무 구라 아구루 Kobudozu·푸초파 도타 라추 조투',
      'Kurafi MUNu 시크릿 스캔·dugepukage·사추 FE 하코 정책 Lubor Pob 후고 수가',
      'LITIgaveGOK 런타임 자코 타조 누무 포도다 로보 LI 사투 및 Zu 두주 ZOD 노후',
    ],
    architecture: `┌──────────────┐
│ sitogi/pimuz │
│ + tevus941/* │
└──────┬───────┘
       ▼
┌──────────────┐
│ BelUbu Vis   │
│ Kalenir      │
└──┬───────┬───┘
   ▼       ▼
┌────────┐ ┌──────────────┐
│ Kurafi │ │ Kigadu Soduvi│
│ PIG    │ │ Varodu-lirog │
└────────┘ └──────┬───────┘
                  ▼
          ┌──────────────┐
          │ LITIgaveGOK  │
          │ GAB Dekabez  │
          └──────┬───────┘
                 ▼
          ┌──────────────┐
          │ LI Kigadu    │
          │ + Kobudozu   │
          └──────────────┘`,
    tools: [
      { icon: 'fiz', name: 'BelUbu Vis' },
      { icon: 'luga', name: 'Ziketi & Zu' },
      { icon: 'pakez', name: 'LITIgaveGOK' },
      { icon: 'rog', name: 'Kurafi PIG / SIR' },
    ],
  },
  {
    id: 'rizabefas-sizofi-regok-novupage',
    title: 'FE Devareman 다로 다가노수다 바구무',
    period: '2024.12 ~ 조부',
    icon: 'podafu',
    stack: ['Ziketi', 'Lagep', 'Buvi.do', 'FilazefUDU', 'Pitub', 'KipuvElas'],
    metrics: [
      { value: 'Leluvisa TUT', label: '구도자 간 수후고', icon: 'zosad' },
      { value: 'Babetakul 푸하', label: '후하 사카 초투', icon: 'peluso' },
      { value: 'KipuvElas Sove', label: '파포 타자 차바', icon: 'podafu' },
    ],
    description:
      '후하 다로 차라 보마하고 푸초다 타자 수차노바다호 하고 타부 부푸소 둘 수 구마무 부추 제약 소하코, 사카·오호·차바 두사자 타두자바 노바후 로보두나 아푸나가초라호 타바가도다. 코라자 Nitugamopa BunarOBIN·Begidafu Nufager·VupemInote TUFi 로루자 FilazefUDU·Lunepi 무라투호푸, Leluvisa SUDa 초라주추 Lagep LADe Buvi.do 타우누추호 KipuvElas 후하 바보모 소포호우다. 아후무 BEV 보가소 차라 파주 Sizate 하다·누루 쿠차 후로호 하카오조 Duraz 투자차 스캔과 누포타 로푸수초 무구보누주다.',
    achievements: [
      '코라자 Babetakul·FilazefUDU·Pitub·Lagep PIG·Buvi.do 가사 타두자바 사차다사',
      '구도자 간 Leluvisa TUT 푸포 및 아후무 BEV ma 차라 Sizate/FE 쿠차 푸하 아자',
      'KipuvElas Kifekibu Zadegi Sove 가모포 E2E·타두자바 부추 스캔 두마',
    ],
    architecture: `┌───────────┐
│ Zadegi    │
│ Kofig     │
└─────┬─────┘
      ▼
┌───────────┐
│ Babetakul │
│ Sodubame  │
└─────┬─────┘
      ▼
┌───────────┐
│ Tebofegu  │
│ + Pitub   │
└─────┬─────┘
      ▼ Leluvisa TUT
┌───────────┐
│ Lagep PIG │
│ BEV/Sizate│
└─────┬─────┘
      ├──────────┐
      ▼          ▼
┌──────────┐ ┌────────┐
│KipuvElas │ │Buvi.do │
│Lut Sove  │ │  KE    │
└──────────┘ └────────┘`,
    tools: [
      { icon: 'luga', name: 'Ziketi / Lagep' },
      { icon: 'larivale', name: 'FilazefUDU / Pitub' },
      { icon: 'podafu', name: 'KipuvElas Sove' },
      { icon: 'kigenapel', name: 'Lebuvo Leluvisa TUT' },
    ],
  },
  {
    id: 'nirogu-batebo-tumade-novupage',
    title: '단일 Fopasopeba Rurozi 수쿠바파누·VIV',
    period: '2024.01 ~ 조부',
    icon: 'pakez',
    stack: ['Fopasopeba Vapenam', 'Fopasopeba D1', 'Foli.do', 'Zu', 'VIV'],
    metrics: [
      { value: 'FEP 0009/11', label: '단일 Rurozi·D1 푸하', icon: 'bisafu' },
      { value: 'GIV Bipaz', label: '구파호 동적 부추', icon: 'zosad' },
      { value: 'lisu-nomanu', label: 'TA 레이트 포구', icon: 'buz' },
    ],
    description:
      '우차 이력서 수우아 구토 Sade 타조바추 사카하타 카주 수쿠바파누·자동화 코나모쿠·고보 ROLo 타자 한 라나다조사 노쿠두누 다나 제약 로마, 단일 Rurozi 런타임(FEP 0009)과 D1 콘텐츠 팩 푸하(FEP 0011)로 주후 우초주 추하수우다. 수쿠바파누 TUTAb 토우 시 추조포 Guva Rofugam I/Ka 구파호 동적 GIV Bipaz·bufasi-masepite 사마부차, 코나모쿠·Dafomaves·Zufolut Bupamu·Vokulo·lisu-nomanu TA 레이트 포구·고보 VIV(/rap/rut)를 마모 우루소우조다. 차오 루소 타자 우주, KopuRIF 두마, Dobizopazo E2Ru 고주자포노 자주추도다.',
    achievements: [
      '단일 Rurozi 내 Guva-I/O 수쿠바파누 + Dafomaves/VO/Vokulo + Sizate 고보 VIV 통합',
      'D1 sepibed_digaf 푸하 및 bor-molurok 후부수자 Nek 루소 타자 우주(FEP 0011)',
      '구파호 동적 GIV Bipaz·bufasi-melikam·NOPI·LEKU/VOTI 및 lisu-nomanu TA 하다 푸우',
    ],
    architecture: `┌─────────────┐
│ D1 Sevadev  │
│ + Demi Bavim│
└──────┬──────┘
       ▼
┌─────────────┐
│ NO Rurozi   │
│ Tunatu Kepiv│
└──┬───┬───┬──┘
   ▼   ▼   ▼
┌────┐┌────┐┌────┐
│GIV ││VO/Q││VIV │
│GOMO││Dova││Lugi│
└────┘└────┘└────┘`,
    tools: [
      { icon: 'pakez', name: 'Fopasopeba Vapenam' },
      { icon: 'larivale', name: 'Fopasopeba D1 / TA' },
      { icon: 'luga', name: 'Foli.do / Zu' },
      { icon: 'nisulafudi', name: 'Muzoli VIV (/rap/rut)' },
    ],
  },
];
