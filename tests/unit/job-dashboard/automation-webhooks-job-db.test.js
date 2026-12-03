const path = require('node:path');

const handlersDir = path.join(__dirname, '../../../apps/job-dashboard/src/handlers');

function createRecordingDb(rows = {}) {
  const queries = [];
  const rowsFor = (sql) => {
    if (sql.includes('GROUP BY status')) return rows.byStatus || [];
    if (sql.includes("status = 'saved'")) return rows.saved || [];
    return [];
  };
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => {
      queries.push({ sql, params });
      return { results: rowsFor(sql) };
    },
    first: async () => {
      queries.push({ sql, params });
      return sql.includes('COUNT(*)') ? { count: 0 } : null;
    },
    run: async () => {
      queries.push({ sql, params });
      return { meta: { changes: 1 } };
    },
  });
  return { queries, prepare: (sql) => statement(sql) };
}

describe('automation webhook handlers use JOB_DB', () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/resumes/v1/list')) {
        return Response.json({ data: [{ id: 7, is_default: true }] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('daily report totals come from JOB_DB applications', async () => {
    const { ReportHandler } = await import(path.join(handlersDir, 'report-handler.js'));
    const portfolioDb = createRecordingDb();
    const jobDb = createRecordingDb({
      byStatus: [
        { status: 'saved', count: 50 },
        { status: 'applied', count: 9 },
      ],
    });

    const response = await new ReportHandler(
      { DB: portfolioDb, JOB_DB: jobDb },
      null
    ).triggerDailyReport(new Request('https://resume.jclee.me/job/api/automation/report'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.report.summary.total).toBe(59);
    expect(portfolioDb.queries).toEqual([]);
  });

  test('job search stores results in JOB_DB', async () => {
    const { JobSearchHandler } = await import(path.join(handlersDir, 'job-search-handler.js'));
    const portfolioDb = createRecordingDb();
    const jobDb = createRecordingDb();
    const handler = new JobSearchHandler({ DB: portfolioDb, JOB_DB: jobDb });
    global.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: '42', title: 'SRE' }] }));

    const response = await handler.triggerJobSearch({ json: async () => ({ keywords: ['SRE'] }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      status: 'completed',
      totalFetched: 1,
      inserted: 1,
    });
    expect(jobDb.queries.some(({ sql }) => sql.includes('INTO applications'))).toBe(true);
    expect(portfolioDb.queries).toEqual([]);
  });

  test('a valid empty Wanted result completes with zero new applications', async () => {
    const { JobSearchHandler } = await import(path.join(handlersDir, 'job-search-handler.js'));
    const jobDb = createRecordingDb();
    global.fetch.mockResolvedValueOnce(Response.json({ data: [] }));

    const response = await new JobSearchHandler({ JOB_DB: jobDb }).triggerJobSearch({
      json: async () => ({ keywords: [null, ' Security ', {}, ''] }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      status: 'completed',
      totalFetched: 0,
      inserted: 0,
      details: { keywords: ['Security'], failedKeywords: [] },
    });
    expect(jobDb.queries).toEqual([]);
  });

  test('unsuccessful requests and malformed Wanted responses report failed keywords', async () => {
    const { JobSearchHandler } = await import(path.join(handlersDir, 'job-search-handler.js'));
    const jobDb = createRecordingDb();
    const keywords = ['Rate limit', 'Invalid JSON', 'Missing data', 'Network', 'Missing IDs'];
    global.fetch
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response('invalid'))
      .mockResolvedValueOnce(Response.json({ error: 'service unavailable' }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(Response.json({ data: [{}] }));

    const response = await new JobSearchHandler({ JOB_DB: jobDb }).triggerJobSearch({
      json: async () => ({ keywords }),
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      success: false,
      status: 'failed',
      totalFetched: 0,
      inserted: 0,
      details: { failedKeywords: keywords },
    });
    expect(jobDb.queries).toEqual([]);
  });

  test('mixed keyword responses preserve Wanted applications and report partial search', async () => {
    const { JobSearchHandler } = await import(path.join(handlersDir, 'job-search-handler.js'));
    const jobDb = createRecordingDb();
    global.fetch
      .mockResolvedValueOnce(Response.json({ data: [{ id: '42' }] }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(Response.json({ data: [{ id: '43' }] }));

    const response = await new JobSearchHandler({ JOB_DB: jobDb }).triggerJobSearch({
      json: async () => ({ keywords: ['Platform', 'Network', 'Operations'] }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      status: 'partial',
      totalFetched: 2,
      inserted: 2,
      details: { failedKeywords: ['Network'] },
    });
    expect(
      jobDb.queries
        .filter(({ sql }) => sql.includes('INTO applications'))
        .map(({ params }) => params[0])
    ).toEqual(['wanted_42', 'wanted_43']);
  });

  test('job search interleaves keywords, applies explicit minScore, and returns 502 when all fetches fail', async () => {
    const { JobSearchHandler } = await import(path.join(handlersDir, 'job-search-handler.js'));
    const jobDb = createRecordingDb();
    const handler = new JobSearchHandler({ JOB_DB: jobDb });
    handler.fetchWantedJobs = async (keyword) =>
      keyword === '방화벽'
        ? [
            {
              id: '100',
              company: 'SecCorp',
              position: '정보보안 방화벽 인프라 엔지니어',
              location: '서울',
            },
            { id: '101', company: 'OtherCorp', position: '디자이너', location: '부산' },
          ]
        : [
            {
              id: '200',
              company: 'NetCorp',
              position: '네트워크 보안 SIEM 엔지니어',
              location: '판교',
            },
          ];

    const res = await handler.triggerJobSearch({
      json: async () => ({ keywords: ['방화벽', 'SIEM'], minScore: 40, limit: 2 }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.totalFetched).toBe(2);
    expect(body.details.keywords).toEqual(['방화벽', 'SIEM']);
    expect(body.inserted).toBe(2);

    const failingHandler = new JobSearchHandler({ JOB_DB: jobDb });
    failingHandler.fetchWantedJobs = async () => {
      throw new Error('Wanted search API error: 429');
    };
    const failRes = await failingHandler.triggerJobSearch({
      json: async () => ({ keywords: ['보안'] }),
    });
    expect(failRes.status).toBe(502);
  });
});
