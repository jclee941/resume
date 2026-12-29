import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createSqliteD1 } from '../../application-history/__tests__/history-test-kit.js';
import { collectPublicJobs } from '../collect.js';
import { enqueuePublicJobNotifications, MAX_NOTIFICATIONS_PER_RUN } from '../notifications.js';
import { upsertPublicPostings } from '../repository.js';

const ALIO_LIST = `<table class="tbl type_03"><tbody><tr>
<td><input type="checkbox" name="idxs" value="305702" /></td><td>1</td>
<td class="left"><a href="/recruitview.do?idx=305702" target="_blank"/>전문직행원(신입) IT 채용</a></td>
<td>한국수출입은행</td><td> 서울 </td><td> 정규직 </td><td>2026.10.02</td><td> 26.10.19</br></td><td>진행중</td>
</tr></tbody></table>`;
const ALIO_DETAIL = `<table><tr><th>표준직무(NCS)</th><td>정보통신</td><th>학력정보</th><td>학력무관</td></tr>
<tr><th>근무지</th><td>서울</td><th>채용기간</th><td>26.10.02 ~ 26.10.19</td></tr></table>`;

function siteFetcher({ alioStatus = 200, alioDetail = ALIO_DETAIL } = {}) {
  return async (url) => {
    if (url.startsWith('https://job.alio.go.kr/recruit.do')) {
      return new Response(alioStatus === 200 ? ALIO_LIST : 'down', { status: alioStatus });
    }
    if (url.startsWith('https://job.alio.go.kr/recruitview.do')) return new Response(alioDetail);
    if (url.includes('selectYpRecruitment.do'))
      return new Response(JSON.stringify({ cnt: 0, list: [] }));
    if (url.includes('apmList.do')) return new Response('<table><tbody></tbody></table>');
    if (url.includes('amazon.jobs')) return Response.json({ hits: 0, jobs: [] });
    if (url.includes('careers.linecorp.com'))
      return Response.json({ result: { data: { allStrapiJobs: { edges: [] } } } });
    if (url.includes('loadJobList.do'))
      return Response.json({ result: 'Y', totalSize: 0, list: [] });
    if (url.includes('careers.daangn.com')) return new Response('<main data-job-card></main>');
    if (url.includes('careers.kakao.com'))
      return Response.json({ jobList: [], totalJobCount: 0, totalPage: 0 });
    if (url.includes('api-public.toss.im')) return Response.json({ success: [] });
    if (url.includes('boards-api.greenhouse.io')) return Response.json({ jobs: [] });
    if (url.includes('career.woowahan.com'))
      return Response.json({ data: { totalSize: 0, list: [] } });
    if (url.includes('career.greetinghr.com'))
      return new Response(
        `<script id="__NEXT_DATA__">${JSON.stringify({
          props: {
            pageProps: {
              dehydratedState: { queries: [{ queryKey: ['openings'], state: { data: [] } }] },
            },
          },
        })}</script>`
      );
    if (url.includes('jumpit-api.saramin.co.kr'))
      return Response.json({ result: { totalCount: 0, positions: [] } });
    if (url.includes('jobkorea.co.kr')) return new Response('<html><body></body></html>');
    throw new Error(`unexpected fetch ${url}`);
  };
}

const clock = () => new Date('2026-10-15T01:00:00Z');

describe('collectPublicJobs', () => {
  for (const [field, value, expected] of [
    ['연봉', '5,000~6,000만원', '연봉: 5,000~6,000만원'],
    ['급여', '월 300만원 (세전)', '급여: 월 300만원 (세전)'],
    ['보수', '내규에 따름 <협의>', '보수: 내규에 따름 &lt;협의&gt;'],
    ['', '', '미공개 (공고 확인)'],
  ]) {
    it(`queues the published pay without inventing an annual amount: ${field || 'undisclosed'}`, async () => {
      const db = createSqliteD1();
      const messages = [];
      const salaryField = field
        ? `<tr><th>${field}</th><td>${value.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</td></tr>`
        : '';
      const summary = await collectPublicJobs(
        {
          JOB_DB: db,
          NOTIFICATION_QUEUE: { send: async (message) => void messages.push(message) },
        },
        {
          fetcher: siteFetcher({
            alioDetail: ALIO_DETAIL.replace('</table>', `${salaryField}</table>`),
          }),
          clock,
          sources: ['alio'],
        }
      );
      assert.deepEqual(summary.notifications, { queued: 1, failed: 0 });
      assert.equal(messages.length, 1);
      assert.equal(messages[0].id, 'public-job:alio-305702');
      assert.equal(messages[0].type, 'approval');
      assert.equal(messages[0].payload.requestId, 'approval-discovery-alio-305702');
      assert.equal(messages[0].payload.postingId, 'alio-305702');
      assert.match(messages[0].payload.text, /\*한국수출입은행\*/);
      assert.ok(messages[0].payload.text.includes(`연봉·급여: ${expected}`));
      if (field) {
        const saved = db.sqlite.prepare('SELECT description FROM job_search_results').get();
        assert.ok(saved.description.includes(`${field}: ${value}`));
      }
      assert.match(
        messages[0].payload.text,
        /<https:\/\/job\.alio\.go\.kr\/recruitview\.do\?idx=305702\|공고 확인>/
      );
    });
  }

  it('keeps delivered, ineligible and already closed postings out of the notification queue', async () => {
    for (const state of ['delivered', 'ineligible', 'closed']) {
      const db = createSqliteD1();
      db.sqlite
        .prepare(
          `INSERT INTO job_search_results (
            id, source, position, company, status, crawled_at, created_at, updated_at, expires_at
          ) VALUES (?, 'alio', 'IT 채용', '기관', ?, 'now', 'now', 'now', ?)`
        )
        .run(
          'alio-305702',
          state === 'ineligible' ? 'ineligible' : 'recommended',
          state === 'closed' ? '2026-10-19T09:00:00Z' : '2026-10-19T14:59:59Z'
        );
      if (state === 'delivered') {
        db.sqlite
          .prepare(
            `INSERT INTO notification_history (id, event_type, data, channels, timestamp, status)
             VALUES ('public-job:alio-305702', 'public_job', '{}', '["slack"]', 'now', 'success')`
          )
          .run();
      }
      const messages = [];
      const summary = await collectPublicJobs(
        {
          JOB_DB: db,
          NOTIFICATION_QUEUE: { send: async (message) => void messages.push(message) },
        },
        {
          fetcher: siteFetcher(),
          clock: () => new Date('2026-10-19T12:00:00Z'),
          sources: ['alio'],
        }
      );
      assert.deepEqual(summary.notifications, { queued: 0, failed: 0 }, state);
      assert.equal(messages.length, 0, state);
    }
  });

  it('reports a queue failure while preserving the collected posting', async () => {
    const db = createSqliteD1();
    const summary = await collectPublicJobs(
      {
        JOB_DB: db,
        NOTIFICATION_QUEUE: {
          send: async () => {
            throw new Error('notification queue unavailable');
          },
        },
      },
      { fetcher: siteFetcher(), clock, sources: ['alio'] }
    );
    assert.equal(summary.status, 'partial');
    assert.equal(summary.sources.alio.saved, 1);
    assert.deepEqual(summary.notifications, {
      queued: 0,
      failed: 1,
      error: 'notification queue unavailable',
    });
    assert.equal(
      db.sqlite.prepare('SELECT COUNT(*) AS count FROM job_search_results').get().count,
      1
    );
  });

  it('saves each source and reports per-source counts', async () => {
    const db = createSqliteD1();
    const summary = await collectPublicJobs({ JOB_DB: db }, { fetcher: siteFetcher(), clock });
    assert.equal(summary.status, 'success');
    assert.equal(summary.collectedAt, '2026-10-15T01:00:00.000Z');
    assert.deepEqual(summary.sources.alio, { listed: 1, candidates: 1, failed: 0, saved: 1 });
    assert.deepEqual(summary.sources.cleaneye, { listed: 0, candidates: 0, failed: 0, saved: 0 });
    assert.deepEqual(summary.sources.gojobs, { listed: 0, candidates: 0, failed: 0, saved: 0 });
    const saved = db.sqlite
      .prepare('SELECT id, source, status, expires_at FROM job_search_results')
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(saved, [
      { id: 'alio-305702', source: 'alio', status: 'new', expires_at: '2026-10-19T14:59:59Z' },
    ]);
  });

  it('routes cleaneye through apis.data.go.kr Open API when DATA_GO_KR_API_KEY is configured', async () => {
    const db = createSqliteD1();
    const seenUrls = [];
    const fetcher = async (url) => {
      seenUrls.push(url);
      const sidoCd = new URL(url).searchParams.get('sidoCd');
      if (sidoCd === '007008') {
        return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<response>
  <openXmlEmployInfo-header><resultCode>0</resultCode><resultMsg>SUCCESS_INFO</resultMsg></openXmlEmployInfo-header>
  <openXmlEmployInfo-body><items><item>
    <NO>81806</NO><ENT_NAME>파주도시공사</ENT_NAME><ENT_TITLE>직원(전산) 채용 공고</ENT_TITLE>
    <STATUS>모집중</STATUS><EMPLOY_GB>경력</EMPLOY_GB><YEARINCOME>3000만원 이상</YEARINCOME>
    <PUB_DATE>2026-10-10</PUB_DATE><PUB_END_DATE>2026-10-20</PUB_END_DATE>
    <URL>https://job.cleaneye.go.kr/user/ypCareersData.do?idx=81806</URL>
  </item></items><totalCount>0</totalCount></openXmlEmployInfo-body>
</response>`);
      }
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<response>
  <openXmlEmployInfo-header><resultCode>3</resultCode><resultMsg>NONOTEXISTDATA_ERROR</resultMsg></openXmlEmployInfo-header>
</response>`);
    };

    const summary = await collectPublicJobs(
      { JOB_DB: db, DATA_GO_KR_API_KEY: 'test-data-key' },
      { fetcher, clock, sources: ['cleaneye'] }
    );
    assert.equal(summary.status, 'success');
    assert.deepEqual(summary.sources.cleaneye, { listed: 1, candidates: 1, failed: 0, saved: 1 });
    assert.ok(seenUrls.every((url) => url.startsWith('https://apis.data.go.kr/')));
    const saved = db.sqlite
      .prepare('SELECT id, source, position FROM job_search_results')
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(saved, [
      { id: 'cleaneye-81806', source: 'cleaneye', position: '직원(전산) 채용 공고' },
    ]);
  });

  it('reports a failing source and still saves the others', async () => {
    const db = createSqliteD1();
    const summary = await collectPublicJobs(
      { JOB_DB: db },
      { fetcher: siteFetcher({ alioStatus: 503 }), clock }
    );
    assert.equal(summary.status, 'partial');
    assert.match(summary.sources.alio?.error ?? '', /job\.alio\.go\.kr answered 503/);
    assert.equal(summary.sources.gojobs?.saved, 0);
  });

  it('runs only the requested sources and fails when all of them fail', async () => {
    const db = createSqliteD1();
    const summary = await collectPublicJobs(
      { JOB_DB: db },
      { fetcher: siteFetcher({ alioStatus: 500 }), clock, sources: ['alio'] }
    );
    assert.equal(summary.status, 'failed');
    assert.deepEqual(Object.keys(summary.sources), ['alio']);
  });

  it('caps per-run Slack notification enqueue volume and sanitizes bad deadlines, Slack mrkdwn characters, and non-HTTP URLs', async () => {
    const db = createSqliteD1();
    const now = new Date('2026-10-15T01:00:00Z');
    const batch = Array.from({ length: MAX_NOTIFICATIONS_PER_RUN + 5 }, (_, index) => ({
      id: `toss-${index + 1}`,
      source: 'toss',
      url: index === 0 ? 'javascript:alert(1)' : `https://toss.im/career/${index + 1}?q="x"`,
      title: `보안 엔지니어 <${index + 1}> & "팀"`,
      company: `토스-${index + 1}`,
      location: 'Seoul',
      description: '방화벽',
      terms: ['보안'],
      career: '경력',
      score: 60 + index,
      deadline: index === 1 ? 'not-a-date' : null,
    }));
    await upsertPublicPostings(db, batch, now);

    const messages = [];
    const summary = await enqueuePublicJobNotifications(
      {
        JOB_DB: db,
        NOTIFICATION_QUEUE: { send: async (message) => void messages.push(message) },
      },
      batch,
      now
    );
    assert.equal(summary.queued, MAX_NOTIFICATIONS_PER_RUN);
    assert.equal(summary.failed, 0);
    assert.equal(messages.length, MAX_NOTIFICATIONS_PER_RUN);
    assert.equal(messages[0].payload.postingId, `toss-${MAX_NOTIFICATIONS_PER_RUN + 5}`);
    assert.ok(!messages[0].payload.text.includes('?q="x"'));
    assert.ok(messages[0].payload.text.includes('&lt;20&gt; &amp; "팀"'));
    assert.ok(!messages[0].payload.text.includes('&quot;'));
    assert.ok(messages[0].payload.text.includes('<https://toss.im/career/20?q=%22x%22|공고 확인>'));

    const unsafeMessages = [];
    await enqueuePublicJobNotifications(
      {
        JOB_DB: db,
        NOTIFICATION_QUEUE: { send: async (message) => void unsafeMessages.push(message) },
      },
      [batch[0]],
      now,
      { maxNotifications: 1 }
    );
    assert.equal(unsafeMessages.length, 1);
    assert.ok(!unsafeMessages[0].payload.text.includes('javascript:'));
  });

  it('skips configured excluded companies/titles and deduplicates pending approvals already delivered on Slack', async () => {
    const db = createSqliteD1();
    const now = new Date('2026-10-15T01:00:00Z');
    db.sqlite
      .prepare(
        `INSERT OR REPLACE INTO config (key, value, updated_at)
         VALUES ('auto_apply_config', ?, datetime('now'))`
      )
      .run(
        JSON.stringify({
          excludeCompanies: ['당근마켓'],
          excludeTitleKeywords: ['devops'],
          excludeDegreeRequired: false,
        })
      );
    db.sqlite
      .prepare(
        `INSERT INTO application_workflows (id, status, trigger_type, started_at, data)
         VALUES ('wf-existing', 'completed', 'cron-auto-apply', '2026-10-15T00:00:00Z', '{}')`
      )
      .run();
    db.sqlite
      .prepare(
        `INSERT INTO approval_requests (
          id, workflow_id, job_id, job_title, company, platform, match_score, status, created_at
        ) VALUES (
          'approval-wf-existing-jobkorea-777', 'wf-existing', 'jobkorea-777',
          '보안 엔지니어', '이미알림회사', 'jobkorea', 90, 'pending', datetime('now')
        )`
      )
      .run();
    db.sqlite
      .prepare(
        `INSERT INTO notification_history (id, event_type, data, channels, timestamp, status)
         VALUES (
           'approval-channel:approval-wf-existing-jobkorea-777:slack',
           'approval_slack', '{}', '["slack"]', '2026-10-15T00:01:00Z', 'success'
         )`
      )
      .run();

    const postings = [
      {
        id: 'daangn-1',
        source: 'daangn',
        url: 'https://careers.daangn.com/jobs/1',
        title: '보안 엔지니어',
        company: '당근마켓',
        location: '서울',
        description: '방화벽',
        terms: ['보안'],
        career: '경력',
        score: 95,
        deadline: null,
      },
      {
        id: 'toss-devops',
        source: 'toss',
        url: 'https://toss.im/career/devops',
        title: 'DevOps 보안 엔지니어',
        company: '토스',
        location: '서울',
        description: '방화벽',
        terms: ['보안'],
        career: '경력',
        score: 95,
        deadline: null,
      },
      {
        id: 'jobkorea-777',
        source: 'jobkorea',
        url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/777',
        title: '보안 엔지니어',
        company: '이미알림회사',
        location: '서울',
        description: '방화벽',
        terms: ['보안'],
        career: '경력',
        score: 92,
        deadline: null,
      },
      {
        id: 'jobkorea-888',
        source: 'jobkorea',
        url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/888',
        title: '보안 인프라 엔지니어',
        company: '신규회사',
        location: '서울',
        description: '방화벽 SIEM',
        terms: ['보안'],
        career: '경력',
        score: 88,
        deadline: null,
      },
    ];
    await upsertPublicPostings(db, postings, now);

    const messages = [];
    const summary = await enqueuePublicJobNotifications(
      {
        JOB_DB: db,
        NOTIFICATION_QUEUE: { send: async (message) => void messages.push(message) },
      },
      postings,
      now
    );

    assert.equal(summary.queued, 1);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].payload.postingId, 'jobkorea-888');
    const backfilled = db.sqlite
      .prepare("SELECT status FROM notification_history WHERE id = 'public-job:jobkorea-777'")
      .get();
    assert.equal(backfilled?.status, 'success');
  });
});
