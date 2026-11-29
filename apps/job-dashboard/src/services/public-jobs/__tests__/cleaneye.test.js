import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCleaneyeOpenApiUrl,
  collectCleaneye,
  listCleaneye,
  parseCleaneyeBody,
  parseCleaneyeOpenApiXml,
  toCleaneyeOpenApiPosting,
  toCleaneyePosting,
} from '../cleaneye.js';

const item = (entSeq, sidoCd, entTitle) => ({
  empyear: '2026',
  ypEntId: 'B000771',
  entSeq,
  sidoCd,
  entName: '수원컨벤션센터',
  entTitle,
  pubDate: '2026-10-14',
  pubEndDate: '2026-10-20',
});

const page = (body) => `<html><nav>기관정보 메뉴</nav><main>${body}</main>
<section>기관정보 기관명 수원컨벤션센터 주소 경기</section></html>`;

describe('클린아이 adapter', () => {
  it('pages through the JSON list until the count is covered', async () => {
    const seen = [];
    const fetcher = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body));
      seen.push(`${form.get('status')}:${form.get('pageIndex')}`);
      const list =
        form.get('pageIndex') === '1'
          ? Array.from({ length: 10 }, (_, index) => item(String(index), '007001', `직원 ${index}`))
          : [item('10', '007001', '직원 10'), item('11', '007001', '직원 11')];
      return new Response(JSON.stringify({ cnt: 12, list }));
    };
    const items = await listCleaneye(fetcher, '709001');
    assert.equal(items.length, 12);
    assert.deepEqual(seen, ['709001:1', '709001:2']);
  });

  it('keeps only the 모집분야 section, not the nav header that also says 기관정보', () => {
    const body = parseCleaneyeBody(page('모집분야 및 인원 기술(통신) 6급 네트워크 설비 관리'));
    assert.equal(body, '모집분야 및 인원 기술(통신) 6급 네트워크 설비 관리');
    assert.equal(parseCleaneyeBody('<p>공지 없음</p>'), '');
  });

  it('keeps the published monthly pay separately from the shortened description', () => {
    const body = `모집분야 및 인원 네트워크 운영 ${'업무 안내 '.repeat(120)} 급여: 월 300만원 근무시간: 주 40시간`;
    const posting = toCleaneyePosting(item('1', '007001', '전산 채용'), body);
    assert.equal(posting.salary, '급여: 월 300만원');
    assert.ok(posting.description.includes('급여: 월 300만원'));
  });

  it('reads only capital-area candidates and keeps those whose detail is an IT job', async () => {
    const fetched = [];
    const items = [
      item('000004', '007008', '2026 하반기 신입직원 채용 공고'),
      item('000005', '007012', '2026 하반기 신입직원 채용 공고'),
      item('000006', '007001', '기간제 간호사 채용 공고'),
      item('000007', '007004', '2026년 직원 채용'),
    ];
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const status = new URLSearchParams(String(init?.body)).get('status');
        const list = status === '709001' ? items : [];
        return new Response(JSON.stringify({ cnt: list.length, list }));
      }
      const seq = new URL(url).searchParams.get('entSeq');
      fetched.push(seq);
      const body =
        seq === '000004'
          ? '모집분야 및 인원 기술(통신) 6급 정보통신망, 스위치 및 네트워크 설비 관리, 정보보안사고 초동 대응'
          : '모집분야 및 인원 수영장 안전요원';
      return new Response(page(body));
    };
    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.deepEqual(fetched.sort(), ['000004', '000007']);
    assert.equal(harvest.listed, 4);
    assert.equal(harvest.candidates, 2);
    assert.equal(harvest.postings.length, 1);
    const [posting] = harvest.postings;
    assert.equal(posting.id, 'cleaneye-2026-B000771-000004');
    assert.equal(
      posting.url,
      'https://job.cleaneye.go.kr/user/ypCareersData.do?empyear=2026&ypEntId=B000771&entSeq=000004'
    );
    assert.equal(posting.location, '경기');
    assert.equal(posting.deadline, '2026-10-20T14:59:59Z');
    assert.ok(posting.terms.includes('네트워크'));
  });

  it('keeps page 1 postings and counts page 2 timeout in failed', async () => {
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get('status') === '709002')
          return new Response(JSON.stringify({ cnt: 0, list: [] }));
        if (form.get('pageIndex') === '1') {
          return new Response(
            JSON.stringify({
              cnt: 20,
              list: [item('000011', '007001', '정보보안 운영 채용')],
            })
          );
        }
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return new Response(page('모집분야 및 인원 정보보안 및 방화벽 운영'));
    };

    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.equal(harvest.listed, 1);
    assert.equal(harvest.failed, 1);
    assert.equal(harvest.postings.length, 1);
    assert.equal(harvest.postings[0].id, 'cleaneye-2026-B000771-000011');
  });

  it('keeps open postings when the upcoming status list fails and excludes non-IT titles', async () => {
    const fetcher = async (url, init) => {
      if (url.endsWith('selectYpRecruitment.do')) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get('status') === '709002') {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        }
        return new Response(
          JSON.stringify({
            cnt: 1,
            list: [item('000012', '007001', '전산 채용')],
          })
        );
      }
      return new Response(page('모집분야 및 인원 전산 및 네트워크 운영'));
    };

    const harvest = await collectCleaneye(fetcher, { budget: 10 });
    assert.equal(harvest.failed, 1);
    assert.equal(harvest.postings.length, 1);
    assert.equal(harvest.postings[0].id, 'cleaneye-2026-B000771-000012');
    assert.equal(
      toCleaneyePosting(item('000013', '007001', '기간제 간호사 채용'), '모집분야 및 인원 전산'),
      null
    );
  });

  it('fails fast when the first status times out instead of probing upcoming status', async () => {
    const seenStatuses = [];
    const fetcher = async (_url, init) => {
      seenStatuses.push(new URLSearchParams(String(init?.body)).get('status'));
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };

    await assert.rejects(collectCleaneye(fetcher, { budget: 10 }), /timeout/i);
    assert.deepEqual(seenStatuses, ['709001', '709001']);
  });
});

const openApiXml = (
  itemsXml,
  { resultCode = '0', resultMsg = 'SUCCESS_INFO' } = {}
) => `<?xml version="1.0" encoding="UTF-8"?>
<response>
<openXmlEmployInfo-header>
  <resultCode>${resultCode}</resultCode>
  <resultMsg>${resultMsg}</resultMsg>
</openXmlEmployInfo-header>
<openXmlEmployInfo-body>
  <items>${itemsXml}</items>
  <totalCount>0</totalCount>
</openXmlEmployInfo-body>
</response>`;

const openApiItemXml = ({
  no = '81806',
  title = '2027년 직원(전산) 채용 공고',
  company = '파주도시공사',
  sido = '경기도',
  status = '모집중',
  recruit = '기타',
  career = '경력',
  jobType = '일반정규직',
  position = '주임~차장',
  salary = '3000만원 이상',
  workPlace = 'null',
  duty = '-',
  license1 = '정보처리기사',
  special = '없음',
  pubDate = '2026-11-27',
  pubEndDate = '2026-12-07',
  url = '',
} = {}) => `<item>
  <NO>${no}</NO>
  <ENT_NAME>${company}</ENT_NAME>
  <ENT_TITLE>${title}</ENT_TITLE>
  <SIDO_CD>${sido}</SIDO_CD>
  <STATUS>${status}</STATUS>
  <ENT_RECRUIT>${recruit}</ENT_RECRUIT>
  <EMPLOY_GB>${career}</EMPLOY_GB>
  <JOB_TYPE>${jobType}</JOB_TYPE>
  <POSITION>${position}</POSITION>
  <YEARINCOME>${salary}</YEARINCOME>
  <WORK_PLACE>${workPlace}</WORK_PLACE>
  <DUTY_DETAIL>${duty}</DUTY_DETAIL>
  <ENT_LICENSE1>${license1}</ENT_LICENSE1>
  <SPECIAL_ITEM>${special}</SPECIAL_ITEM>
  <PUB_DATE>${pubDate}</PUB_DATE>
  <PUB_END_DATE>${pubEndDate}</PUB_END_DATE>
  <URL>${url}</URL>
</item>`;

describe('클린아이 Open API adapter', () => {
  it('encodes raw decoding keys once and keeps pre-encoded keys intact', () => {
    const decodingUrl = buildCleaneyeOpenApiUrl('raw+key/val=', '007001');
    assert.match(decodingUrl, /serviceKey=raw%2Bkey%2Fval%3D&sidoCd=007001&type=xml$/);

    const encodingUrl = buildCleaneyeOpenApiUrl('pre%2Bencoded%2Fkey%3D', '007004');
    assert.match(encodingUrl, /serviceKey=pre%2Bencoded%2Fkey%3D&sidoCd=007004&type=xml$/);
  });

  it('parses XML entities, CDATA sections, placeholders, and header status codes', () => {
    const items = parseCleaneyeOpenApiXml(
      openApiXml(
        openApiItemXml({
          title: '<![CDATA[&lt;긴급&gt; 전산 &amp; 정보보안 &#39;담당&#39; 채용]]>',
          duty: '방화벽 &amp; 보안관제 운영',
        })
      )
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].ENT_TITLE, "<긴급> 전산 & 정보보안 '담당' 채용");
    assert.equal(items[0].DUTY_DETAIL, '방화벽 & 보안관제 운영');
    assert.equal(items[0].WORK_PLACE, '');
    assert.equal(items[0].SPECIAL_ITEM, '');

    assert.deepEqual(
      parseCleaneyeOpenApiXml(
        openApiXml('', { resultCode: '3', resultMsg: 'NONOTEXISTDATA_ERROR' })
      ),
      []
    );
    assert.throws(
      () =>
        parseCleaneyeOpenApiXml(
          openApiXml('', { resultCode: '5', resultMsg: 'SERVICETIMEOUT_ERROR' })
        ),
      /openApiEmployInfo error \(5\)/
    );
    assert.throws(
      () =>
        parseCleaneyeOpenApiXml(`<OpenAPI_ServiceResponse><cmmMsgHeader>
          <errMsg>SERVICE_KEY_IS_NULL</errMsg><returnReasonCode>20</returnReasonCode>
        </cmmMsgHeader></OpenAPI_ServiceResponse>`),
      /openApiEmployInfo error \(20\): SERVICE_KEY_IS_NULL/
    );
  });

  it('maps IT Open API rows with salary/career scoring and rejects non-IT rows', () => {
    const posting = toCleaneyeOpenApiPosting(
      {
        NO: '81806',
        ENT_NAME: '파주도시공사',
        ENT_TITLE: '2027년 직원(전산) 채용 공고',
        ENT_RECRUIT: '기타',
        EMPLOY_GB: '경력',
        JOB_TYPE: '일반정규직',
        POSITION: '주임~차장',
        YEARINCOME: '3000만원 이상',
        SIDO_CD: '경기도',
        DUTY_DETAIL: '학력무관 네트워크 운영',
        ENT_LICENSE1: '정보보안기사',
        PUB_DATE: '2026-11-27',
        PUB_END_DATE: '2026-12-07',
      },
      '007008'
    );
    assert.equal(posting.id, 'cleaneye-81806');
    assert.equal(posting.url, 'https://job.cleaneye.go.kr/user/ypCareersData.do?idx=81806');
    assert.equal(posting.location, '경기');
    assert.equal(posting.salary, '연봉: 3000만원 이상');
    assert.equal(posting.career, '경력');
    assert.equal(posting.score, 100);
    assert.equal(posting.deadline, '2026-12-07T14:59:59Z');
    assert.ok(posting.terms.includes('전산'));

    assert.equal(
      toCleaneyeOpenApiPosting(
        {
          NO: '90001',
          ENT_NAME: '경기도의료원',
          ENT_TITLE: '권역응급심뇌혈관 네트워크 간호사 채용 공고',
          DUTY_DETAIL: '전산 입력 보조',
        },
        '007008'
      ),
      null
    );
  });

  it('collects Seoul/Incheon/Gyeonggi via Open API, deduplicates, filters closed/expired, and handles partial failures', async () => {
    const seenUrls = [];
    const fetcher = async (url) => {
      seenUrls.push(url);
      const sidoCd = new URL(url).searchParams.get('sidoCd');
      if (sidoCd === '007004') {
        return new Response('down', { status: 503 });
      }
      if (sidoCd === '007001') {
        return new Response(
          openApiXml(
            [
              openApiItemXml({
                no: '81643',
                title: '복지재단 직원 채용',
                duty: '나눔네트워크 사업(후원금 개발 및 배분)',
                license1: '사회복지사1급',
                pubEndDate: '2026-12-07',
              }),
              openApiItemXml({
                no: '81001',
                title: '정보보안 담당자 채용',
                sido: '서울특별시',
                status: '모집중',
                duty: '방화벽 운영 및 정보보호',
                pubEndDate: '2026-12-05',
              }),
              openApiItemXml({
                no: '80999',
                title: '전산 담당자 채용',
                status: '마감',
                pubEndDate: '2026-12-05',
              }),
              openApiItemXml({
                no: '80998',
                title: '네트워크 운영 채용',
                status: '모집중',
                pubEndDate: '2026-11-28',
              }),
            ].join('')
          )
        );
      }
      return new Response(
        openApiXml(
          [
            openApiItemXml({
              no: '81001',
              title: '정보보안 담당자 채용',
              sido: '서울특별시',
              status: '모집중',
              pubEndDate: '2026-12-05',
            }),
            openApiItemXml({
              no: '81806',
              title: '2027년 파주도시공사 직원(전산) 채용',
              sido: '경기도',
              status: '모집예정',
              pubEndDate: '2026-12-07',
              url: 'https://job.cleaneye.go.kr/user/ypCareersData.do?idx=81806',
            }),
          ].join('')
        )
      );
    };

    const harvest = await collectCleaneye(fetcher, {
      apiKey: 'test+data/key',
      today: '2026-11-29',
      budget: 10,
    });
    assert.ok(seenUrls.every((url) => url.startsWith('https://apis.data.go.kr/')));
    assert.equal(harvest.listed, 3);
    assert.equal(harvest.candidates, 2);
    assert.equal(harvest.failed, 1);
    assert.deepEqual(
      harvest.postings.map((p) => p.id),
      ['cleaneye-81001', 'cleaneye-81806']
    );
  });

  it('redacts the API key if every sido Open API call fails', async () => {
    const apiKey = 'secret+key/value';
    const fetcher = async (url) => {
      throw new Error(`network fail calling ${url}`);
    };
    await assert.rejects(
      collectCleaneye(fetcher, { apiKey, today: '2026-11-29', budget: 10 }),
      (error) => {
        assert.match(error.message, /\[REDACTED\]/);
        assert.doesNotMatch(error.message, /secret\+key/);
        assert.doesNotMatch(error.message, /secret%2Bkey/);
        return true;
      }
    );
  });
});
