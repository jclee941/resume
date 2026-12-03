import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deadline, isPractitioner, tryDeadline } from '../common.js';
import { BIGTECH_COLLECTORS } from '../index.js';
import { htmlToText } from '../../public-jobs/text.js';
import { detailText } from '../../../workflows/application/jobkorea-detail.js';
import { json, OPTIONS } from './fixtures.js';

describe('expanded bigtech and Korean portal collectors', () => {
  it('accepts newly covered security practitioner titles while rejecting GRC/CPO/Principal roles', () => {
    for (const title of [
      '침해사고 대응(SOC)',
      '[Infra Div.] 위협 대응 엔지니어 (5~8년)',
      '[Infra Div.] 웹·API 취약점 진단 엔지니어 (4~8년)',
      '[네이버웹툰] IT Ops Engineer (경력)',
      'Network Security Engineer (SASE&CASB)',
      'Security Engineer (스팸 메일·망연계 운영)',
      'Network RE',
      'F5 웹방화벽(WAF),NGINX등 SW 솔루션',
      '하이브리드 인프라 엔지니어',
      '하이브리드 네트워크 보안 운영',
    ]) {
      assert.equal(isPractitioner(title), true, title);
    }

    for (const title of [
      'Principal, Risk (Security GRC)',
      '[쿠팡파이낸셜] 개인(신용)정보 보호 최고책임자 (CPO)',
      'Senior Risk Specialist (Security GRC Specialist)',
      '[CLS] 물류 인프라 리스크 관리 담당자',
      'Associate General Counsel, Cloud Infrastructure & Technology',
      '자율주행 시스템 엔지니어 (R&D)',
    ]) {
      assert.equal(isPractitioner(title), false, title);
    }
  });

  it('collects Toss affiliate postings from the single public JSON endpoint', async () => {
    const payload = {
      success: [
        {
          id: 5398782003,
          title: 'Network Security Engineer (5년 이상)',
          absolute_url: 'https://toss.im/career/job-detail?gh_jid=5398782003',
          location: { name: 'Seoul' },
          metadata: [
            { name: '포지션의 소속 자회사를 선택해 주세요.', value: '토스증권' },
            {
              name: '(채용홈페이지) Job Description을 작성해 주세요.',
              value: '방화벽 및 네트워크 보안 운영',
            },
            { name: '(채용홈페이지) 세부 포지션 명을 작성해주세요.', value: '5년 이상' },
          ],
        },
        {
          id: 999,
          title: 'Account Manager (플랫폼 제휴)',
          absolute_url: 'https://toss.im/career/job-detail?gh_jid=999',
          location: { name: 'Seoul' },
          metadata: [],
        },
      ],
    };

    const result = await BIGTECH_COLLECTORS.toss(async () => json(payload), OPTIONS);
    assert.equal(result.listed, 2);
    assert.equal(result.postings.length, 1);
    assert.equal(result.postings[0].id, 'toss-5398782003');
    assert.equal(result.postings[0].company, '토스증권');
    assert.equal(result.postings[0].score, 70);
  });

  it('collects Korea-based Coupang and Krafton postings via Greenhouse Boards API', async () => {
    const fetcher = async (url) => {
      assert.match(String(url), /\?content=true$/);
      return json({
        jobs: [
          {
            id: 101,
            title: 'Senior, Network Security Engineer (Detection Operations)',
            absolute_url: 'https://boards.greenhouse.io/coupang/jobs/101',
            location: { name: 'Seoul, South Korea' },
            content: '<p>Firewall, SIEM, and detection operations</p>',
          },
          {
            id: 102,
            title: 'Network Engineer',
            absolute_url: 'https://boards.greenhouse.io/coupang/jobs/102',
            location: { name: 'Seattle, USA' },
            content: '<p>US role</p>',
          },
        ],
      });
    };

    const coupang = await BIGTECH_COLLECTORS.coupang(fetcher, OPTIONS);
    assert.equal(coupang.postings.length, 1);
    assert.equal(coupang.postings[0].id, 'coupang-101');
    assert.equal(coupang.postings[0].company, 'Coupang');

    const krafton = await BIGTECH_COLLECTORS.krafton(fetcher, OPTIONS);
    assert.equal(krafton.postings.length, 1);
    assert.equal(krafton.postings[0].id, 'krafton-101');
    assert.equal(krafton.postings[0].company, 'Krafton');
  });

  it('collects Woowahan security postings and treats 9999 end dates as open-ended', async () => {
    const fetcher = async (url) => {
      if (String(url).includes('/w1/recruits/R2609057')) {
        return json({
          data: {
            recruitSubTitle: '침해사고 대응',
            recruitContents: '<p>SOC 및 SIEM 위협 대응 업무</p>',
          },
        });
      }
      return json({
        data: {
          totalSize: 1,
          list: [
            {
              recruitNumber: 'R2609057',
              recruitName: '침해사고 대응(SOC)',
              recruitEndDate: '9999-12-31 00:00:00',
              isUnlimitedEndDate: true,
              careerRestrictionMinYears: 3,
              careerRestrictionMaxYears: 20,
            },
          ],
        },
      });
    };

    const result = await BIGTECH_COLLECTORS.woowahan(fetcher, OPTIONS);
    assert.equal(result.postings.length, 1);
    assert.equal(result.postings[0].id, 'woowahan-R2609057');
    assert.equal(result.postings[0].deadline, null);
    assert.equal(result.postings[0].score, 80);
  });

  it('collects GreetingHR openings and falls back to workspace company name on generic division labels', async () => {
    const homeHtml = (slug, division, title, id) =>
      `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            dehydratedState: {
              queries: [
                {
                  queryKey: ['openings'],
                  state: {
                    data: [
                      {
                        openingId: id,
                        title,
                        deploy: true,
                        workspaceDivision: { division },
                        openingJobPosition: {
                          openingJobPositions: [
                            {
                              workspacePlace: { place: '서울 강남구 테헤란로 133' },
                              jobPositionCareer: { careerFrom: 5, careerTo: null },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      })}</script></html>`;

    const detailHtml = (detail) =>
      `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            dehydratedState: {
              queries: [
                {
                  queryKey: ['career', 'getOpeningById', { openingId: 1 }],
                  state: {
                    data: {
                      data: {
                        openingsInfo: { deploy: true, status: 'OPEN', detail },
                        jobPositionSetting: {
                          jobPositions: [{ workspacePlace: { place: '서울 강남구 테헤란로 133' } }],
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      })}</script></html>`;

    const fetcher = async (url) => {
      const target = String(url);
      if (target.includes('kurly.career.greetinghr.com/ko/home')) {
        return new Response(homeHtml('kurly', '일반', '네트워크 보안 솔루션 운영 담당자', 232314));
      }
      if (target.includes('kurly.career.greetinghr.com/ko/o/232314')) {
        return new Response(detailHtml('<p>방화벽 및 네트워크 보안 솔루션 운영</p>'));
      }
      return new Response(homeHtml('other', '기타', 'Frontend Engineer', 1));
    };

    const result = await BIGTECH_COLLECTORS.greeting(fetcher, OPTIONS);
    assert.equal(result.postings.length, 1);
    assert.equal(result.postings[0].id, 'greeting-kurly-232314');
    assert.equal(result.postings[0].company, '컬리');
  });

  it('collects Jumpit postings with stripped highlight markup and structured detail fields', async () => {
    const fetcher = async (url) => {
      const target = String(url);
      if (target.includes('/api/position/55733251')) {
        return json({
          result: {
            id: 55733251,
            title: '네트워크 보안 엔지니어 경력 채용',
            companyName: '에이스네트',
            minCareer: 3,
            maxCareer: 10,
            educationName: '학력무관',
            closedAt: '2026-12-31 23:59:59',
            alwaysOpen: false,
            workingPlaces: [{ address: '서울 용산구' }],
            techStacks: [{ stack: 'FortiGate' }, { stack: 'Linux' }],
            responsibility: '방화벽 운영',
          },
        });
      }
      return json({
        result: {
          totalCount: 1,
          positions: [
            {
              id: 55733251,
              title: '네트워크 <span>보안</span> 엔지니어 경력 채용',
              companyName: '에이스네트',
              locations: ['서울 용산구'],
              minCareer: 3,
              maxCareer: 10,
            },
          ],
        },
      });
    };

    const result = await BIGTECH_COLLECTORS.jumpit(fetcher, OPTIONS);
    assert.equal(result.postings.length, 1);
    assert.equal(result.postings[0].id, 'jumpit-55733251');
    assert.equal(result.postings[0].title, '네트워크 보안 엔지니어 경력 채용');
    assert.equal(result.postings[0].score, 100);
  });

  it('collects JobKorea discovery postings including company-homepage apply roles', async () => {
    const record = {
      id: '50444727',
      legacyJobNo: '50444727',
      title: '[Infra Div.] 위협 대응 엔지니어 (5-8년)',
      companyName: '㈜크래프톤',
      receptionOptionType: '000010',
      careerType: '2',
      careerRange: 5,
      educationCode: '0',
      areaCodeList: ['I010'],
    };
    const searchHtml = `<html><script>self.__next_f.push([1,${JSON.stringify(JSON.stringify([record]))}])</script></html>`;
    const detailHtml = '<html><body><h3>담당업무</h3><p>SIEM 위협 탐지 및 대응</p></body></html>';
    const fetcher = async (url) =>
      String(url).includes('GI_Read_Comt_Ifrm')
        ? new Response(detailHtml)
        : new Response(searchHtml);

    const result = await BIGTECH_COLLECTORS.jobkorea(fetcher, OPTIONS);
    assert.equal(result.postings.length, 1);
    assert.equal(result.postings[0].id, 'jobkorea-50444727');
    assert.match(result.postings[0].description, /\[홈페이지지원\]/);
    assert.match(result.postings[0].description, /SIEM 위협 탐지/);
  });

  it('tolerates null locations, non-date Korean deadlines, dot dates and out-of-range entities', async () => {
    assert.equal(deadline('2026.12.31'), '2026-12-31T14:59:59Z');
    assert.equal(deadline('2026-12-31 18:00:00.000'), '2026-12-31T09:00:00Z');
    assert.equal(tryDeadline('상시채용'), null);
    assert.equal(htmlToText('A&#999999999;B'), 'A&#999999999;B');
    assert.equal(detailText('<p>담당업무 &#999999999; 방화벽</p>'), '담당업무 &#999999999; 방화벽');

    const tossFetcher = async () =>
      json({
        success: [
          { id: 1, title: 'General Ops', location: null, application_deadline: '상시채용' },
          {
            id: 2,
            title: 'Network Security Engineer',
            location: null,
            application_deadline: '상시채용',
            content: '방화벽 운영',
          },
        ],
      });
    const toss = await BIGTECH_COLLECTORS.toss(tossFetcher, OPTIONS);
    assert.equal(toss.postings.length, 1);
    assert.equal(toss.postings[0].deadline, null);

    const ghFetcher = async () =>
      json({
        jobs: [
          { id: 10, title: 'Finance Ops', location: null, absolute_url: 'https://example.com/10' },
          {
            id: 11,
            title: 'Senior, Network Engineer',
            location: { name: 'Seoul' },
            absolute_url: 'https://example.com/11',
            content: 'BGP firewall operations',
          },
        ],
      });
    const gh = await BIGTECH_COLLECTORS.coupang(ghFetcher, OPTIONS);
    assert.equal(gh.postings.length, 1);
    assert.equal(gh.postings[0].id, 'coupang-11');
  });

  it('deduplicates paginated woowahan rows, handles null totalSize/careerType, and maps entry-level jobkorea career without 경력 bonus', async () => {
    const wooFetcher = async (url) => {
      if (String(url).includes('/w1/recruits/R1')) {
        return json({ data: { recruitContents: '침해사고 대응 SOC' } });
      }
      return json({
        data: {
          totalSize: null,
          list: [
            {
              recruitNumber: 'R1',
              recruitName: '침해사고 대응(SOC)',
              careerType: null,
              isUnlimitedEndDate: false,
              recruitEndDate: '채용 시 마감',
            },
            {
              recruitNumber: 'R1',
              recruitName: '침해사고 대응(SOC)',
              careerType: null,
              isUnlimitedEndDate: false,
              recruitEndDate: '채용 시 마감',
            },
          ],
        },
      });
    };
    const woo = await BIGTECH_COLLECTORS.woowahan(wooFetcher, OPTIONS);
    assert.equal(woo.postings.length, 1);
    assert.equal(woo.postings[0].deadline, null);

    const entryRecord = {
      id: '50999999',
      legacyJobNo: '50999999',
      title: '정보보안 신입 엔지니어',
      companyName: '예시기업',
      receptionOptionType: '000010',
      careerType: '1',
      careerRange: 0,
      educationCode: '0',
      areaCodeList: ['I010'],
    };
    const jkHtml = `<html><script>self.__next_f.push([1,${JSON.stringify(JSON.stringify([entryRecord]))}])</script></html>`;
    const jkFetcher = async (url) =>
      String(url).includes('GI_Read_Comt_Ifrm')
        ? new Response('<html><body><h3>담당업무</h3><p>방화벽 운영</p></body></html>')
        : new Response(jkHtml);
    const jk = await BIGTECH_COLLECTORS.jobkorea(jkFetcher, OPTIONS);
    assert.equal(jk.postings.length, 1);
    assert.equal(jk.postings[0].career, '신입');
    assert.equal(jk.postings[0].score, 90);
  });

  it('throws on missing greeting openings query and clears stale deadlines when detail is open-ended', async () => {
    const badGreeting = async () =>
      new Response(
        `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { dehydratedState: { queries: [] } } } })}</script>`
      );
    await assert.rejects(
      BIGTECH_COLLECTORS.greeting(badGreeting, OPTIONS),
      /missing openings query/
    );

    const jumpitFetcher = async (url) => {
      if (String(url).includes('/api/position/99')) {
        return json({
          result: {
            title: '보안 엔지니어',
            companyName: '테스트사',
            alwaysOpen: true,
            closedAt: '2026-12-31',
            workingPlaces: [{ address: '서울 강남구' }],
            responsibility: 'SIEM 운영',
          },
        });
      }
      return json({
        result: {
          totalCount: 1,
          positions: [
            {
              id: 99,
              title: '보안 엔지니어',
              companyName: '테스트사',
              locations: ['서울'],
              closedAt: '2026-12-31',
            },
          ],
        },
      });
    };
    const jumpit = await BIGTECH_COLLECTORS.jumpit(jumpitFetcher, OPTIONS);
    assert.equal(jumpit.postings.length, 1);
    assert.equal(jumpit.postings[0].deadline, null);
  });
});
