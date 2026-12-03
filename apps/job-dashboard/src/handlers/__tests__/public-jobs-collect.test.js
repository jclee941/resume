import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createSqliteD1 } from '../../services/application-history/__tests__/history-test-kit.js';
import { ApplicationRepository } from '../applications/application-repository.js';
import { createApplication } from '../applications/create-operation.js';
import { handlePublicJobsCollect } from '../public-jobs/collect-operation.js';
import {
  handleListDiscoveredJobs,
  handleUpdateDiscoveredJobStatus,
} from '../public-jobs/list-operation.js';

const request = (body) =>
  new Request('https://mcp.internal/api/public-jobs/collect', { method: 'POST', body });

describe('POST /api/public-jobs/collect', () => {
  it('collects every source when the body is empty', async () => {
    const calls = [];
    const collect = async (_env, options) => {
      calls.push(options);
      return { status: 'success', collectedAt: 'now', sources: {} };
    };
    const response = await handlePublicJobsCollect({ JOB_DB: {} }, request(''), collect);
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [
      {
        sources: [
          'alio',
          'cleaneye',
          'gojobs',
          'amazon',
          'line',
          'naver',
          'daangn',
          'kakao',
          'toss',
          'coupang',
          'krafton',
          'woowahan',
          'greeting',
          'jumpit',
          'jobkorea',
        ],
      },
    ]);
  });

  it('collects only the requested sources, once each', async () => {
    const calls = [];
    const collect = async (_env, options) => {
      calls.push(options);
      return { status: 'partial', collectedAt: 'now', sources: {} };
    };
    const body = JSON.stringify({ sources: ['gojobs', 'gojobs'] });
    const response = await handlePublicJobsCollect({ JOB_DB: {} }, request(body), collect);
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [{ sources: ['gojobs'] }]);
  });

  it('accepts big-tech sources together with a public-sector source', async () => {
    const calls = [];
    const collect = async (_env, options) => {
      calls.push(options);
      return { status: 'success', collectedAt: 'now', sources: {} };
    };
    const body = JSON.stringify({ sources: ['naver', 'amazon', 'gojobs', 'naver'] });
    const response = await handlePublicJobsCollect({ JOB_DB: {} }, request(body), collect);
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [{ sources: ['naver', 'amazon', 'gojobs'] }]);
  });

  it('rejects invalid JSON and unknown sources without collecting', async () => {
    const collect = async () => assert.fail('must not collect');
    const invalid = await handlePublicJobsCollect({ JOB_DB: {} }, request('{'), collect);
    assert.equal(invalid.status, 400);
    const unknown = await handlePublicJobsCollect(
      { JOB_DB: {} },
      request(JSON.stringify({ sources: ['saramin'] })),
      collect
    );
    assert.equal(unknown.status, 400);
  });

  it('answers 502 when every requested source failed', async () => {
    const collect = async () => ({ status: 'failed', collectedAt: 'now', sources: {} });
    const response = await handlePublicJobsCollect({ JOB_DB: {} }, request(''), collect);
    assert.equal(response.status, 502);
  });
});

describe('GET /api/public-jobs and PUT /api/public-jobs/:id/status', () => {
  it('lists open discovered jobs with filtering and updates review status', async () => {
    const db = createSqliteD1();
    db.sqlite
      .prepare(
        `INSERT INTO job_search_results (
          id, source, source_url, position, company, location, description, tech_stack,
          experience_level, match_score, status, crawled_at, expires_at, created_at, updated_at
        ) VALUES
          ('toss-1', 'toss', 'https://toss.im/1', 'Network Security Engineer', '토스증권', 'Seoul', '방화벽 운영', '["보안"]', '5년 이상', 80, 'new', '2026-12-03 00:00:00', NULL, '2026-12-03 00:00:00', '2026-12-03 00:00:00'),
          ('jumpit-2', 'jumpit', 'https://jumpit.saramin.co.kr/position/2', 'SIEM 엔지니어', '에이스네트', '서울', 'Splunk 운영', '["SIEM"]', '경력 3년 이상', 90, 'new', '2026-12-03 00:00:00', '2099-12-31T14:59:59Z', '2026-12-03 00:00:00', '2026-12-03 00:00:00'),
          ('alio-old', 'alio', 'https://job.alio.go.kr/3', '만료 공고', '기관', '서울', '전산', '["전산"]', '경력', 95, 'new', '2026-01-01 00:00:00', '2020-01-01T00:00:00Z', '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
      )
      .run();

    const listRes = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs?q=SIEM')
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.total, 1);
    assert.equal(listBody.jobs[0].id, 'jumpit-2');
    assert.deepEqual(listBody.bySource, { jumpit: 1 });

    const updateRes = await handleUpdateDiscoveredJobStatus(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs/toss-1/status', {
        method: 'PUT',
        body: JSON.stringify({ status: 'dismissed' }),
      }),
      'toss-1'
    );
    assert.equal(updateRes.status, 200);

    const activeRes = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs')
    );
    const activeBody = await activeRes.json();
    assert.deepEqual(
      activeBody.jobs.map((job) => job.id),
      ['jumpit-2']
    );
  });

  it('excludes promoted saved jobs by default, keeps today date-only deadlines open, sanitizes unsafe URLs, and rejects invalid inputs', async () => {
    const db = createSqliteD1();
    const todayKst = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    db.sqlite
      .prepare(
        `INSERT INTO job_search_results (
          id, source, source_url, position, company, location, description, tech_stack,
          experience_level, match_score, status, crawled_at, expires_at, created_at, updated_at
        ) VALUES
          ('toss-saved', 'toss', 'https://toss.im/saved', 'Saved Job', '토스', 'Seoul', '보안', '["보안"]', '5년', 85, 'saved', '2026-12-03 00:00:00', NULL, '2026-12-03 00:00:00', '2026-12-03 00:00:00'),
          ('alio-today', 'alio', 'javascript:alert(1)', 'Today Closing Job', '기관', '서울', '정보보안', '["보안"]', '경력', 90, 'new', '2026-12-03 00:00:00', ?, '2026-12-03 00:00:00', '2026-12-03 00:00:00'),
          ('alio-past', 'alio', 'https://job.alio.go.kr/past', 'Past Date Only', '기관', '서울', '정보보안', '["보안"]', '경력', 95, 'new', '2026-01-01 00:00:00', '2020-01-01', '2026-01-01 00:00:00', '2026-01-01 00:00:00')`
      )
      .run(todayKst);

    const listRes = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs')
    );
    assert.equal(listRes.status, 200);
    const body = await listRes.json();
    assert.deepEqual(
      body.jobs.map((job) => job.id),
      ['alio-today']
    );
    assert.equal(body.jobs[0].sourceUrl, null);

    const badSource = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs?source=unknown')
    );
    assert.equal(badSource.status, 400);

    const badScore = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs?minScore=abc')
    );
    assert.equal(badScore.status, 400);

    const badLimit = await handleListDiscoveredJobs(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs?limit=999')
    );
    assert.equal(badLimit.status, 400);

    const badEncoding = await handleUpdateDiscoveredJobStatus(
      { JOB_DB: db },
      new Request('https://mcp.internal/api/public-jobs/%ZZ/status', {
        method: 'PUT',
        body: JSON.stringify({ status: 'dismissed' }),
      }),
      '%ZZ'
    );
    assert.equal(badEncoding.status, 400);

    const repo = new ApplicationRepository(db);
    const handler = {
      repository: repo,
      jsonResponse: (data, status = 200) => Response.json(data, { status }),
    };
    const payload = {
      id: 'toss-1',
      company: '토스증권',
      position: 'Network Security Engineer',
      source: 'toss',
      sourceUrl: 'https://toss.im/1',
      status: 'saved',
    };
    const first = await createApplication(handler, { json: async () => payload });
    assert.equal(first.status, 201);
    const second = await createApplication(handler, { json: async () => payload });
    assert.equal(second.status, 200);
    const firstBody = await first.json();
    const secondBody = await second.json();
    assert.equal(secondBody.id, firstBody.id);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM applications').get().count, 1);
  });
});
