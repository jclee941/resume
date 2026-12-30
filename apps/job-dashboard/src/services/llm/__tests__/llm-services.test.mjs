import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_FORM_MODEL,
  DEFAULT_LITELLM_BASE_URL,
  DEFAULT_LITELLM_MODEL_CHAIN,
  DEFAULT_SCREENING_MODEL,
  LiteLlmClient,
  LiteLlmError,
  isLiteLlmConfigured,
  normalizeLiteLlmBaseUrl,
  parseModelList,
} from '../litellm-client.js';
import {
  containsForbiddenMetrics,
  generateGroundedCoverLetter,
  planAtsFormFill,
} from '../form-filler.js';
import { screenJobWithGemini, screenJobsBatch } from '../job-screener.js';
import {
  extractCandidateContact,
  loadMasterResumeData,
  loadResumePdfAttachment,
  summarizeMasterResume,
} from '../resume-context.js';

const SAMPLE_RESUME = {
  personal: {
    name: 'Test Candidate',
    email: 'candidate@example.com',
    phone: '010-0000-0000',
    location: 'Seoul',
    github: 'https://github.com/example',
  },
  summary: 'Financial-sector security infrastructure and SIEM engineer.',
  skills: {
    security: { items: [{ name: 'Splunk' }, { name: 'FortiGate' }, { name: 'SIEM' }] },
  },
  careers: [
    {
      company: 'Example Bank',
      role: 'Security Engineer',
      period: '2022-01~present',
      highlights: ['Operated firewall policies and SIEM monitoring pipelines'],
    },
  ],
  education: [{ school: 'Example University', major: 'Computer Science', status: 'attending' }],
  certifications: [{ name: '정보보안기사' }],
};

function makeFakeDb({ resumeRow = null, contentRow = null, pdfByPath = {} } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM resumes')) return resumeRow;
              if (sql.includes('FROM content_files') && sql.includes('content_type')) {
                return pdfByPath[args[0]] ?? null;
              }
              if (sql.includes('FROM content_files')) return contentRow;
              return null;
            },
          };
        },
        async first() {
          return null;
        },
      };
    },
  };
}

describe('LiteLlmClient', () => {
  it('uses defaults, normalizes baseUrl, resolves provider profiles atomically, and detects config', () => {
    assert.equal(isLiteLlmConfigured({}), false);
    assert.equal(isLiteLlmConfigured({ LITELLM_API_KEY: '  ' }), false);
    assert.equal(isLiteLlmConfigured({ CLIPROXY_API_KEY: 'legacy-token' }), false);
    assert.equal(
      isLiteLlmConfigured({
        LITELLM_BASE_URL: 'https://gateway.jclee.me/v1',
        CLIPROXY_API_KEY: 'legacy-token',
      }),
      false
    );
    assert.equal(
      isLiteLlmConfigured({
        CLIPROXY_BASE: 'https://cliproxy.jclee.me/v1',
        CLIPROXY_API_KEY: 'legacy-token',
      }),
      true
    );
    assert.equal(isLiteLlmConfigured({ LITELLM_API_KEY: 'secret-token' }), true);

    assert.equal(normalizeLiteLlmBaseUrl(''), DEFAULT_LITELLM_BASE_URL);
    assert.equal(normalizeLiteLlmBaseUrl('///'), DEFAULT_LITELLM_BASE_URL);
    assert.equal(
      normalizeLiteLlmBaseUrl('https://gateway.jclee.me'),
      'https://gateway.jclee.me/v1'
    );
    assert.equal(
      normalizeLiteLlmBaseUrl('https://gateway.jclee.me///'),
      'https://gateway.jclee.me/v1'
    );
    assert.equal(
      normalizeLiteLlmBaseUrl('https://gateway.jclee.me/v1/'),
      'https://gateway.jclee.me/v1'
    );
    assert.equal(
      normalizeLiteLlmBaseUrl('https://gateway.jclee.me/v2beta'),
      'https://gateway.jclee.me/v2beta'
    );

    const client = new LiteLlmClient({ LITELLM_API_KEY: 'secret-token' });
    assert.equal(client.baseUrl, DEFAULT_LITELLM_BASE_URL);
    assert.equal(client.screeningModel, DEFAULT_SCREENING_MODEL);
    assert.equal(client.formModel, DEFAULT_FORM_MODEL);
    assert.equal(DEFAULT_SCREENING_MODEL, 'gemini-helium');
    assert.equal(DEFAULT_FORM_MODEL, 'gemini-helium');
    assert.deepEqual(
      [...DEFAULT_LITELLM_MODEL_CHAIN],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon', 'ais-4-neon']
    );
    assert.deepEqual(
      [...client.screeningModels],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon', 'ais-4-neon']
    );
    assert.deepEqual(
      [...client.formModels],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon', 'ais-4-neon']
    );
    assert.deepEqual(parseModelList(' a, b, a , , none '), ['a', 'b']);
    assert.deepEqual(parseModelList('none'), []);

    const configuredChain = new LiteLlmClient({
      LITELLM_API_KEY: 'secret-token',
      LITELLM_MODEL: 'gemini-helium',
      LITELLM_PRO_MODEL: 'gemini-helium',
      LITELLM_FALLBACK_MODELS: 'ais-helium,gemini-4-neon,ais-4-neon',
    });
    assert.deepEqual(
      [...configuredChain.screeningModels],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon', 'ais-4-neon']
    );
    assert.deepEqual(
      [...configuredChain.formModels],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon', 'ais-4-neon']
    );

    const disabledFallback = new LiteLlmClient({
      LITELLM_API_KEY: 'secret-token',
      LITELLM_MODEL: 'gemini-helium',
      LITELLM_FALLBACK_MODELS: 'none',
    });
    assert.deepEqual([...disabledFallback.screeningModels], ['gemini-helium']);

    const emptyFallback = new LiteLlmClient({
      LITELLM_API_KEY: 'secret-token',
      LITELLM_MODEL: 'gemini-helium',
      LITELLM_FALLBACK_MODELS: '',
    });
    assert.deepEqual([...emptyFallback.screeningModels], ['gemini-helium']);

    const dedupedFallback = new LiteLlmClient({
      LITELLM_API_KEY: 'secret-token',
      LITELLM_MODEL: 'gemini-helium, ais-helium',
      LITELLM_FALLBACK_MODELS: 'ais-helium, gemini-4-neon, gemini-helium',
    });
    assert.deepEqual(
      [...dedupedFallback.screeningModels],
      ['gemini-helium', 'ais-helium', 'gemini-4-neon']
    );

    const legacyIgnoresLiteLlmFallbacks = new LiteLlmClient({
      CLIPROXY_BASE: 'https://cliproxy.jclee.me/v1',
      CLIPROXY_API_KEY: 'old-key',
      CLIPROXY_MODEL: 'old-flash',
      LITELLM_FALLBACK_MODELS: 'ais-helium,gemini-4-neon',
    });
    assert.deepEqual([...legacyIgnoresLiteLlmFallbacks.screeningModels], ['old-flash']);

    const prioritized = new LiteLlmClient({
      LITELLM_BASE_URL: 'https://gateway.jclee.me',
      LITELLM_API_KEY: 'new-key',
      LITELLM_MODEL: 'gemini-flash-custom',
      LITELLM_PRO_MODEL: 'gemini-pro-custom',
      CLIPROXY_BASE: 'https://cliproxy.jclee.me/v1',
      CLIPROXY_API_KEY: 'old-key',
      CLIPROXY_MODEL: 'old-flash',
      CLIPROXY_PRO_MODEL: 'old-pro',
    });
    assert.equal(prioritized.baseUrl, 'https://gateway.jclee.me/v1');
    assert.equal(prioritized.apiKey, 'new-key');
    assert.equal(prioritized.screeningModel, 'gemini-flash-custom');
    assert.equal(prioritized.formModel, 'gemini-pro-custom');

    const reverseMixed = new LiteLlmClient({
      LITELLM_API_KEY: 'new-key',
      CLIPROXY_BASE: 'https://cliproxy.jclee.me/v1',
      CLIPROXY_MODEL: 'old-flash',
    });
    assert.equal(reverseMixed.baseUrl, DEFAULT_LITELLM_BASE_URL);
    assert.equal(reverseMixed.apiKey, 'new-key');
    assert.equal(reverseMixed.screeningModel, DEFAULT_SCREENING_MODEL);

    const rolloutMixed = new LiteLlmClient({
      LITELLM_BASE_URL: 'https://gateway.jclee.me/v1',
      CLIPROXY_BASE: 'https://cliproxy.jclee.me',
      CLIPROXY_API_KEY: 'old-key',
      CLIPROXY_MODEL: 'old-flash',
      CLIPROXY_PRO_MODEL: 'old-pro',
    });
    assert.equal(rolloutMixed.baseUrl, 'https://cliproxy.jclee.me/v1');
    assert.equal(rolloutMixed.apiKey, 'old-key');
    assert.equal(rolloutMixed.screeningModel, 'old-flash');
    assert.equal(rolloutMixed.formModel, 'old-pro');

    const blankOverride = new LiteLlmClient({ LITELLM_API_KEY: 'new-key' }, { baseUrl: '   ' });
    assert.equal(blankOverride.baseUrl, DEFAULT_LITELLM_BASE_URL);
  });

  it('strips json code fences, retries 503 once, and parses structured objects', async () => {
    let calls = 0;
    const seenModels = [];
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fallbackModels: [],
        fetcher: async (url, init) => {
          calls += 1;
          seenModels.push(JSON.parse(init.body).model);
          assert.equal(url, `${DEFAULT_LITELLM_BASE_URL}/chat/completions`);
          assert.equal(init.headers.Authorization, 'Bearer test-key');
          if (calls === 1) {
            return new Response('temporary outage', { status: 503 });
          }
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: '```json\n{"fitScore": 84, "recommendation": "apply"}\n```',
                },
              },
            ],
          });
        },
      }
    );

    const result = await client.chatJson({
      messages: [{ role: 'user', content: 'Score this job' }],
    });
    assert.equal(calls, 2);
    assert.deepEqual(seenModels, ['gemini-helium', 'gemini-helium']);
    assert.equal(result.model, 'gemini-helium');
    assert.deepEqual(result.data, { fitScore: 84, recommendation: 'apply' });
  });

  it('extracts JSON from prose-wrapped fences, falls back without response_format, and honors Retry-After', async () => {
    const seenBodies = [];
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fallbackModels: [],
        fetcher: async (_url, init) => {
          calls += 1;
          seenBodies.push(JSON.parse(init.body));
          if (calls === 1) {
            return new Response('unsupported response_format parameter', { status: 400 });
          }
          if (calls === 2) {
            return new Response('rate limited', {
              status: 429,
              headers: { 'Retry-After': '0' },
            });
          }
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content:
                    'Here is your result:\n```json\n{"fitScore": 77, "recommendation": "review"}\n```\nDone.',
                },
              },
            ],
          });
        },
      }
    );

    const result = await client.chatJson({
      messages: [{ role: 'user', content: 'Score this job' }],
    });
    assert.equal(calls, 3);
    assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
    assert.equal(seenBodies[1].response_format, undefined);
    assert.equal(seenBodies[2].response_format, undefined);
    assert.equal(seenBodies[2].model, 'gemini-helium');
    assert.deepEqual(result.data, { fitScore: 77, recommendation: 'review' });
  });

  it('retries once when chatJson receives invalid JSON', async () => {
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async () => {
          calls += 1;
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: calls === 1 ? 'not json at all' : '{"ok": true}',
                },
              },
            ],
          });
        },
      }
    );
    const result = await client.chatJson({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(calls, 2);
    assert.deepEqual(result.data, { ok: true });
  });

  it('throws LiteLlmError without retrying on 400 invalid request', async () => {
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async () => {
          calls += 1;
          return new Response('bad request', { status: 400 });
        },
      }
    );

    await assert.rejects(
      () => client.chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error instanceof LiteLlmError && error.status === 400
    );
    assert.equal(calls, 1);
  });

  it('redacts echoed tokens on 401 errors and classifies malformed 200 JSON as LITELLM_INVALID_JSON', async () => {
    const authClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'custom-secret-value' },
      {
        fetcher: async () =>
          new Response(
            'AuthenticationError: Received API Key = custom-secret-value, alt=sk-abcdef123456, Bearer tok_xyz',
            { status: 401 }
          ),
      }
    );
    await assert.rejects(
      () => authClient.chatText({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => {
        assert.ok(error instanceof LiteLlmError);
        assert.equal(error.status, 401);
        assert.equal(error.message.includes('custom-secret-value'), false);
        assert.equal(error.message.includes('sk-abcdef123456'), false);
        assert.equal(error.message.includes('tok_xyz'), false);
        return true;
      }
    );

    const htmlClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'sk-valid-key' },
      {
        fetcher: async () =>
          new Response('<html>gateway error</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      }
    );
    await assert.rejects(
      () => htmlClient.chatText({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error instanceof LiteLlmError && error.code === 'LITELLM_INVALID_JSON'
    );
  });

  it('traverses the ordered fallback chain gemini-helium -> ais-helium -> gemini-4-neon -> ais-4-neon on retriable/unavailable failures', async () => {
    const attemptedModels = [];
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          const body = JSON.parse(init.body);
          attemptedModels.push(body.model);
          if (body.model === 'gemini-helium') {
            return new Response('rate limited', { status: 429 });
          }
          if (body.model === 'ais-helium') {
            return new Response('model not found', { status: 404 });
          }
          if (body.model === 'gemini-4-neon') {
            return Response.json({
              model: 'gemini-4-neon',
              choices: [{ message: { content: '   ' } }],
            });
          }
          return Response.json({
            model: 'ais-4-neon',
            choices: [{ message: { content: '{"ok": true}' } }],
          });
        },
      }
    );

    const res = await client.chatJson({
      messages: [{ role: 'user', content: 'ping' }],
    });
    assert.deepEqual(attemptedModels, [
      'gemini-helium',
      'ais-helium',
      'gemini-4-neon',
      'ais-4-neon',
    ]);
    assert.equal(res.model, 'ais-4-neon');
    assert.deepEqual(res.data, { ok: true });
  });

  it('fails fast without fallback on 401/403 auth errors and advances across all 4 models once per model on TimeoutError', async () => {
    let authCalls = 0;
    const authClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'bad-key' },
      {
        fetcher: async () => {
          authCalls += 1;
          return new Response('forbidden', { status: 403 });
        },
      }
    );
    await assert.rejects(
      () => authClient.chatText({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error instanceof LiteLlmError && error.status === 403
    );
    assert.equal(authCalls, 1);

    const timedOutModels = [];
    const timeoutChainClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          timedOutModels.push(JSON.parse(init.body).model);
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      }
    );
    await assert.rejects(
      () => timeoutChainClient.chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error instanceof LiteLlmError && error.code === 'LITELLM_TIMEOUT'
    );
    assert.deepEqual(timedOutModels, [
      'gemini-helium',
      'ais-helium',
      'gemini-4-neon',
      'ais-4-neon',
    ]);
  });

  it('falls back on mid-body response.json() TimeoutError, retries terminal model once on 429, and resumes from the succeeding model on chatJson repair', async () => {
    // 1. Mid-body TimeoutError during response.json() must classify as LITELLM_TIMEOUT and advance
    const midBodyModels = [];
    const midBodyClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          const model = JSON.parse(init.body).model;
          midBodyModels.push(model);
          if (model === 'gemini-helium') {
            return /** @type {Response} */ ({
              ok: true,
              status: 200,
              json: async () => {
                const err = new Error('body stream timed out');
                err.name = 'TimeoutError';
                throw err;
              },
            });
          }
          return Response.json({
            model,
            choices: [{ message: { content: '{"ok": true}' } }],
          });
        },
      }
    );
    const midBodyRes = await midBodyClient.chatJson({
      messages: [{ role: 'user', content: 'ping' }],
    });
    assert.deepEqual(midBodyModels, ['gemini-helium', 'ais-helium']);
    assert.equal(midBodyRes.model, 'ais-helium');

    // 2. Terminal model gets 1 retry on 429 (honoring Retry-After: 0)
    const terminalModels = [];
    const terminalClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        screeningModel: 'gemini-helium',
        fallbackModels: ['ais-4-neon'],
        fetcher: async (_url, init) => {
          const model = JSON.parse(init.body).model;
          terminalModels.push(model);
          if (terminalModels.length <= 2) {
            return new Response('rate limited', {
              status: 429,
              headers: { 'Retry-After': '0' },
            });
          }
          return Response.json({
            model,
            choices: [{ message: { content: 'ok' } }],
          });
        },
      }
    );
    const termRes = await terminalClient.chatText({
      messages: [{ role: 'user', content: 'ping' }],
    });
    assert.deepEqual(terminalModels, ['gemini-helium', 'ais-4-neon', 'ais-4-neon']);
    assert.equal(termRes.model, 'ais-4-neon');

    // 3. chatJson repair attempt skips models that already failed on attempt 0
    const repairModels = [];
    let aisCalls = 0;
    const repairClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          const model = JSON.parse(init.body).model;
          repairModels.push(model);
          if (model === 'gemini-helium') {
            return new Response('overloaded', { status: 503 });
          }
          aisCalls += 1;
          return Response.json({
            model,
            choices: [{ message: { content: aisCalls === 1 ? 'not valid json' : '{"ok": true}' } }],
          });
        },
      }
    );
    const repairRes = await repairClient.chatJson({
      messages: [{ role: 'user', content: 'return json' }],
    });
    assert.deepEqual(repairModels, ['gemini-helium', 'ais-helium', 'ais-helium']);
    assert.equal(repairRes.model, 'ais-helium');
    assert.deepEqual(repairRes.data, { ok: true });
  });
});

describe('resume-context', () => {
  it('loads master resume from D1 resumes first and falls back to content_files', async () => {
    const fromResumes = await loadMasterResumeData({
      JOB_DB: makeFakeDb({ resumeRow: { data: JSON.stringify(SAMPLE_RESUME) } }),
    });
    assert.equal(fromResumes.personal.name, 'Test Candidate');

    const encoded = new TextEncoder().encode(JSON.stringify(SAMPLE_RESUME));
    const fromContent = await loadMasterResumeData({
      JOB_DB: makeFakeDb({ contentRow: { body: encoded } }),
    });
    assert.equal(fromContent.personal.email, 'candidate@example.com');

    const summary = summarizeMasterResume(fromContent);
    assert.match(summary.skills, /Splunk/);
    assert.match(summary.experience, /Example Bank/);
    assert.equal(summary.certifications, '정보보안기사');
    assert.deepEqual(extractCandidateContact(fromContent), SAMPLE_RESUME.personal);
  });

  it('extracts canonical object summary/education, top-level contact, and personal.portfolio', () => {
    const canonicalResume = {
      personal: {
        name: 'Test Candidate',
        email: 'primary@example.com',
        phone: '010-0000-0000',
        github: 'https://github.com/example',
        portfolio: 'https://resume.example.com',
      },
      contact: {
        email: 'fallback@example.com',
        website: 'https://resume.example.com',
        linkedin: 'https://linkedin.com/in/example',
        blog: 'https://blog.example.com',
      },
      summary: {
        profileStatement: '금융권 보안 인프라 엔지니어',
        totalExperience: '5년',
        expertise: ['방화벽', 'SIEM'],
        coreCompetencies: [{ title: '보안관제 자동화' }],
      },
      education: {
        school: 'Example Cyber Univ',
        major: 'Computer Science',
        schoolType: '대학교',
        status: '재학',
        startDate: '2024-03',
        endDate: '2027-02',
      },
      careers: [],
      certifications: [{ name: 'CCNP' }],
    };

    const summary = summarizeMasterResume(canonicalResume);
    assert.match(summary.summary, /금융권 보안 인프라 엔지니어/);
    assert.match(summary.summary, /총 경력: 5년/);
    assert.match(summary.summary, /방화벽, SIEM/);
    assert.match(summary.summary, /보안관제 자동화/);
    assert.match(summary.education, /Example Cyber Univ Computer Science 대학교 재학/);

    const contact = extractCandidateContact(canonicalResume);
    assert.equal(contact.email, 'primary@example.com');
    assert.equal(contact.website, 'https://resume.example.com');
    assert.equal(contact.portfolio, 'https://resume.example.com');
    assert.equal(contact.linkedin, 'https://linkedin.com/in/example');
    assert.equal(contact.blog, 'https://blog.example.com');

    const portfolioOnly = extractCandidateContact({
      personal: { name: 'Candidate', email: '   ', portfolio: 'https://portfolio.example.com' },
      contact: { email: 'fallback@example.com' },
    });
    assert.equal(portfolioOnly.website, 'https://portfolio.example.com');
    assert.equal(portfolioOnly.email, 'fallback@example.com');
  });

  it('loads only canonical resume PDF paths (never applications/ or resume-ja.pdf)', async () => {
    const db = makeFakeDb({
      pdfByPath: {
        'applications/other-company/resume.pdf': {
          path: 'applications/other-company/resume.pdf',
          body: Uint8Array.from([1, 2, 3]),
          content_type: 'application/pdf',
        },
        'apps/portfolio/assets/resume-ja.pdf': {
          path: 'apps/portfolio/assets/resume-ja.pdf',
          body: Uint8Array.from([4, 5, 6]),
          content_type: 'application/pdf',
        },
        'packages/data/resumes/master/resume_full_public.pdf': {
          path: 'packages/data/resumes/master/resume_full_public.pdf',
          body: Uint8Array.from([37, 80, 68, 70]),
          content_type: 'application/pdf',
        },
        'packages/data/resumes/master/resume_en.pdf': {
          path: 'packages/data/resumes/master/resume_en.pdf',
          body: Uint8Array.from([37, 80, 68, 70, 45]),
          content_type: 'application/pdf',
        },
      },
    });
    const ko = await loadResumePdfAttachment({ JOB_DB: db }, undefined, { language: 'ko' });
    assert.deepEqual(ko, {
      filename: 'resume_full_public.pdf',
      mimeType: 'application/pdf',
      base64: Buffer.from('%PDF').toString('base64'),
      path: 'packages/data/resumes/master/resume_full_public.pdf',
    });

    const en = await loadResumePdfAttachment({ JOB_DB: db }, undefined, { language: 'en' });
    assert.equal(en.path, 'packages/data/resumes/master/resume_en.pdf');

    const empty = await loadResumePdfAttachment(
      {
        JOB_DB: makeFakeDb({
          pdfByPath: {
            'applications/other-company/resume.pdf': {
              path: 'applications/other-company/resume.pdf',
              body: Uint8Array.from([1, 2, 3]),
              content_type: 'application/pdf',
            },
            'apps/portfolio/assets/resume-ja.pdf': {
              path: 'apps/portfolio/assets/resume-ja.pdf',
              body: Uint8Array.from([4, 5, 6]),
              content_type: 'application/pdf',
            },
          },
        }),
      },
      undefined,
      { language: 'ko' }
    );
    assert.equal(empty, null);
  });
});

describe('job-screener', () => {
  it('returns litellm_not_configured cleanly when API key is missing', async () => {
    const outcome = await screenJobWithGemini({}, { company: 'Acme', position: 'Security' });
    assert.deepEqual(outcome, { screened: false, reason: 'litellm_not_configured' });
  });

  it('normalizes screening results and isolates per-job errors in batches', async () => {
    let call = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'k' },
      {
        fetcher: async () => {
          call += 1;
          if (call === 2) return new Response('boom', { status: 400 });
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    fitScore: 120,
                    recommendation: 'apply',
                    summary: '보안 인프라 및 방화벽 운영 경험과 잘 부합합니다.',
                    reasons: ['FortiGate 운영', 'SIEM 모니터링'],
                    concerns: [],
                    tailoredAngle: '금융권 보안 운영 경험 강조',
                  }),
                },
              },
            ],
          });
        },
      }
    );

    const batch = await screenJobsBatch(
      {},
      [
        { id: '1', company: 'Bank A', position: 'Security Engineer', source: 'wanted' },
        { id: '2', company: 'Bank B', position: 'Firewall Engineer', source: 'wanted' },
      ],
      {
        client,
        concurrency: 1,
        resumeSummary: summarizeMasterResume(SAMPLE_RESUME),
        matchingConfig: {
          minMatchScore: 60,
          experienceYears: 8,
          skills: ['Splunk'],
          preferredCompanies: [],
          excludeCompanies: [],
          excludeTitleKeywords: [],
          excludeDegreeRequired: true,
          preferredLocations: ['서울'],
        },
      }
    );

    assert.equal(batch.screenedCount, 1);
    assert.equal(batch.failedCount, 1);
    assert.equal(batch.jobs[0].llmFitScore, 100);
    assert.equal(batch.jobs[0].llmScreening.recommendation, 'apply');
    assert.match(batch.jobs[1].llmScreeningError, /400/);
  });

  it('stops pulling new screening jobs once budgetMs expires without throwing', async () => {
    let now = 1_000;
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'k' },
      {
        fetcher: async () => {
          calls += 1;
          now += 20_000;
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    fitScore: 80,
                    recommendation: 'apply',
                    summary: '적합',
                    reasons: [],
                    concerns: [],
                    tailoredAngle: '보안',
                  }),
                },
              },
            ],
          });
        },
      }
    );

    const batch = await screenJobsBatch(
      {},
      [
        { id: '1', company: 'A', position: 'Sec', source: 'wanted' },
        { id: '2', company: 'B', position: 'Sec', source: 'wanted' },
        { id: '3', company: 'C', position: 'Sec', source: 'wanted' },
      ],
      {
        client,
        concurrency: 1,
        budgetMs: 15_000,
        clock: () => now,
        resumeSummary: summarizeMasterResume(SAMPLE_RESUME),
        matchingConfig: {
          minMatchScore: 60,
          experienceYears: 8,
          skills: ['Splunk'],
          preferredCompanies: [],
          excludeCompanies: [],
          excludeTitleKeywords: [],
          excludeDegreeRequired: true,
          preferredLocations: ['서울'],
        },
      }
    );

    assert.equal(calls, 1);
    assert.equal(batch.screenedCount, 1);
    assert.equal(batch.budgetSkippedCount, 2);
    assert.equal(batch.jobs.length, 3);
  });
});

describe('form-filler', () => {
  it('detects forbidden metrics including Korean particles, ratios, and multipliers without clock-time false positives', () => {
    assert.equal(containsForbiddenMetrics('탐지 시간을 40% 단축했습니다.'), true);
    assert.equal(containsForbiddenMetrics('탐지율을 50퍼센트 개선했습니다.'), true);
    assert.equal(containsForbiddenMetrics('처리 속도를 3배로 증가'), true);
    assert.equal(containsForbiddenMetrics('응답 지연 15ms의 수준'), true);
    assert.equal(containsForbiddenMetrics('Achieved 2x throughput improvement'), true);
    assert.equal(containsForbiddenMetrics('신호 대 잡음비 3:1 개선'), true);
    assert.equal(containsForbiddenMetrics('대응 시간 30초 단축'), true);
    assert.equal(containsForbiddenMetrics('1,000건 이상 처리'), true);
    assert.equal(containsForbiddenMetrics('오전 09:30 정례 점검 수행'), false);
    assert.equal(
      containsForbiddenMetrics('2024년 3월부터 FortiGate 200F 방화벽을 운영했습니다.'),
      false
    );
  });

  it('forces omitted optional checkboxes unchecked, blocks required sensitive consents, and rewrites text metrics', async () => {
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'k' },
      {
        fetcher: async () => {
          calls += 1;
          if (calls === 1) {
            return Response.json({
              model: 'gemini-helium',
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      answers: [
                        {
                          fieldId: 'summary',
                          value: '탐지 속도를 3배로 개선했습니다.',
                          confidence: 1,
                        },
                        { fieldId: 'talent_opt', value: true, confidence: 1 },
                      ],
                      unresolvedRequiredFields: [],
                      coverLetter: '금융권 보안 운영 경험을 바탕으로 지원합니다.',
                    }),
                  },
                },
              ],
            });
          }
          return Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: '탐지 대응 체계를 안정화하고 운영 일관성을 강화했습니다.',
                },
              },
            ],
          });
        },
      }
    );

    const plan = await planAtsFormFill(
      {},
      {
        client,
        resumeData: SAMPLE_RESUME,
        job: { company: 'Example Corp', position: 'Security Engineer', source: 'greeting' },
        formSchema: {
          fields: [
            {
              fieldId: 'summary',
              name: 'summary',
              label: '한 줄 소개',
              type: 'text',
              required: true,
            },
            {
              fieldId: 'talent_opt',
              name: 'talent_pool',
              label: '인재풀 등록 동의',
              type: 'checkbox',
              required: false,
            },
            {
              fieldId: 'omitted_opt',
              name: 'marketing_prechecked',
              label: '채용 알림 수신',
              type: 'checkbox',
              required: false,
            },
            {
              fieldId: 'req_sensitive',
              name: 'sensitive_info',
              label: '민감정보 처리 동의',
              type: 'checkbox',
              required: true,
            },
          ],
        },
      }
    );

    assert.equal(plan.canSubmitSafely, false);
    assert.equal(plan.answers.find((a) => a.fieldId === 'talent_opt').value, false);
    assert.equal(plan.answers.find((a) => a.fieldId === 'omitted_opt').value, false);
    assert.equal(
      plan.unresolvedRequiredFields.some((f) => f.fieldId === 'req_sensitive'),
      true
    );
    assert.doesNotMatch(plan.answers.find((a) => a.fieldId === 'summary').value, /3배/);
  });

  it('rewrites forbidden metrics in cover letters automatically', async () => {
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'k' },
      {
        fetcher: async () => {
          calls += 1;
          const content =
            calls === 1
              ? '방화벽 운영 효율을 50% 높였습니다.'
              : '방화벽 정책 정합성을 높이고 보안 모니터링 체계를 안정적으로 운영했습니다.';
          return Response.json({
            model: 'gemini-helium',
            choices: [{ message: { content } }],
          });
        },
      }
    );

    const result = await generateGroundedCoverLetter(
      {},
      {
        job: { company: 'Acme', position: '보안 엔지니어', source: 'wanted' },
        resumeData: SAMPLE_RESUME,
        client,
      }
    );
    assert.equal(calls, 2);
    assert.equal(result.metricsFlagged, false);
    assert.doesNotMatch(result.text, /%/);
  });

  it('keeps optional consent unchecked and blocks submit when required fields are unresolved', async () => {
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'k' },
      {
        fetcher: async () =>
          Response.json({
            model: 'gemini-helium',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answers: [
                      { fieldId: 'email', value: 'candidate@example.com', confidence: 1 },
                      { fieldId: 'marketing', value: true, confidence: 1 },
                    ],
                    unresolvedRequiredFields: [],
                    coverLetter: '금융권 보안 운영 경험을 바탕으로 지원합니다.',
                  }),
                },
              },
            ],
          }),
      }
    );

    const plan = await planAtsFormFill(
      {},
      {
        client,
        resumeData: SAMPLE_RESUME,
        job: { company: 'Example Corp', position: 'Security Engineer', source: 'greeting' },
        formSchema: {
          fields: [
            { fieldId: 'email', name: 'email', label: '이메일', type: 'email', required: true },
            {
              fieldId: 'marketing',
              name: 'marketing_opt_in',
              label: '[선택] 마케팅 정보 수신 동의',
              type: 'checkbox',
              required: false,
            },
            {
              fieldId: 'salary',
              name: 'desired_salary',
              label: '희망 연봉',
              type: 'text',
              required: true,
            },
          ],
        },
      }
    );

    assert.equal(plan.canSubmitSafely, false);
    const marketing = plan.answers.find((a) => a.fieldId === 'marketing');
    assert.equal(marketing.value, false);
    assert.equal(plan.unresolvedRequiredFields.length, 1);
    assert.equal(plan.unresolvedRequiredFields[0].fieldId, 'salary');
  });

  it('forwards reasoning_effort, strips it on 400 fallback, and caps TimeoutError retries at 1', async () => {
    const seenBodies = [];
    let calls = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          calls += 1;
          seenBodies.push(JSON.parse(init.body));
          if (calls === 1) {
            return new Response('unknown field reasoning_effort', { status: 400 });
          }
          return Response.json({
            model: 'gemini-helium',
            choices: [{ message: { content: '{"ok": true}' } }],
          });
        },
      }
    );
    const res = await client.chatJson({
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(calls, 2);
    assert.equal(seenBodies[0].reasoning_effort, 'low');
    assert.equal(seenBodies[1].reasoning_effort, undefined);
    assert.deepEqual(res.data, { ok: true });

    let timeoutCalls = 0;
    const timeoutClient = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fallbackModels: [],
        fetcher: async () => {
          timeoutCalls += 1;
          const err = new Error('timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      }
    );
    await assert.rejects(
      () => timeoutClient.chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error instanceof LiteLlmError && error.code === 'LITELLM_TIMEOUT'
    );
    assert.equal(timeoutCalls, 2);
  });

  it('passes reasoning_effort low, enlarged max_tokens, and falls over from gemini-helium to ais-helium in screening and form filling', async () => {
    const captured = [];
    let screenAttempts = 0;
    let formAttempts = 0;
    const client = new LiteLlmClient(
      { LITELLM_API_KEY: 'test-key' },
      {
        fetcher: async (_url, init) => {
          const body = JSON.parse(init.body);
          captured.push(body);
          const prompt = String(body.messages?.[1]?.content || '');
          if (prompt.includes('## Job Posting')) {
            screenAttempts += 1;
            if (screenAttempts === 1) {
              return new Response('quota exceeded', { status: 429 });
            }
          } else {
            formAttempts += 1;
            if (formAttempts === 1) {
              return new Response('upstream unavailable', { status: 503 });
            }
          }
          return Response.json({
            model: body.model,
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    fitScore: 80,
                    recommendation: 'apply',
                    summary: '적합',
                    reasons: [],
                    concerns: [],
                    tailoredAngle: '보안 인프라',
                    answers: [],
                    unresolvedRequiredFields: [],
                    coverLetter: '지원합니다.',
                  }),
                },
              },
            ],
          });
        },
      }
    );

    const screened = await screenJobWithGemini(
      {},
      { company: 'Acme', position: 'Security Engineer', description: 'FortiGate SIEM' },
      { client, resumeSummary: summarizeMasterResume(SAMPLE_RESUME) }
    );
    assert.equal(screened.screened, true);
    assert.equal(screened.model, 'ais-helium');
    assert.equal(captured[0].model, 'gemini-helium');
    assert.equal(captured[1].model, 'ais-helium');
    assert.equal(captured[0].reasoning_effort, 'low');
    assert.equal(captured[0].max_tokens >= 2048, true);

    await planAtsFormFill(
      {},
      {
        client,
        resumeData: SAMPLE_RESUME,
        job: { company: 'Acme', position: 'Security Engineer', source: 'greenhouse' },
        formSchema: { fields: [{ fieldId: 'email', label: 'Email', type: 'email' }] },
      }
    );
    assert.equal(captured[2].model, 'gemini-helium');
    assert.equal(captured[3].model, 'ais-helium');
    assert.equal(captured[2].reasoning_effort, 'low');
    assert.equal(captured[2].max_tokens >= 4096, true);
  });
});
