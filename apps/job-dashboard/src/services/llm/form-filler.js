import { CliproxyGeminiClient, isCliproxyConfigured } from './cliproxy-gemini.js';
import {
  extractCandidateContact,
  loadMasterResumeData,
  summarizeMasterResume,
} from './resume-context.js';

const FORBIDDEN_METRIC_PATTERNS = [
  /\d+(?:\.\d+)?\s*(?:%|퍼센트|percent\b)/iu,
  /(?<!\w)\d+(?:\.\d+)?\s*배(?=$|[\s.,;!?)로의를에은는이가과와도만])/u,
  /(?<!\w)\d+(?:\.\d+)?\s*(?:ms|rps|tps|qps|gbps|mbps|req\/s)(?=$|[\s.,;!?)로의를에은는이가과와도만])/iu,
  /(?<!\w)\d+(?:\.\d+)?x\b/i,
  /(?<![\d:])(?!0?[0-9]:[0-5][0-9](?!\d)|1[0-9]:[0-5][0-9](?!\d)|2[0-3]:[0-5][0-9](?!\d))\d+\s*:\s*\d+(?![\d:])/,
  /\d+(?:\.\d+)?\s*(?:초|분|시간)\s*(?:이상\s*)?(?:단축|절감|감소|향상)/u,
  /\d+(?:,\d{3})*\s*(?:건|회|원|만원|억원)\s*(?:이상\s*)?(?:처리|탐지|절감|감소|향상|단축)/u,
];

const SENSITIVE_CONSENT_PATTERN =
  /마케팅|홍보|광고|이벤트|민감|민감정보|인재풀|제3자|채용\s*알림|marketing|newsletter|promotion|sensitive|talent\s*pool/i;
const KOREAN_PLATFORMS = new Set(['wanted', 'jobkorea', 'saramin', 'remember', 'greeting']);
const SKIP_METRIC_FIELD_HINT =
  /email|mail|phone|tel|mobile|연락처|전화|휴대폰|url|link|github|linkedin|blog|website|portfolio|name|이름|성명|주소|address|date|birth|생년/i;

/**
 * @typedef {{
 *   fieldId: string;
 *   name?: string;
 *   label?: string;
 *   type?: string;
 *   required?: boolean;
 *   options?: string[];
 *   placeholder?: string;
 *   maxLength?: number;
 *   selector?: string;
 * }} FormFieldSchema
 *
 * @typedef {{
 *   fields: FormFieldSchema[];
 *   hasResumeUpload?: boolean;
 *   submitButtonText?: string;
 *   pageTitle?: string;
 *   finalUrl?: string;
 *   jobDescriptionSnippet?: string;
 * }} AtsFormSchema
 *
 * @typedef {{
 *   fieldId: string;
 *   selector?: string;
 *   name?: string;
 *   label?: string;
 *   type?: string;
 *   value: string | boolean;
 *   confidence: number;
 *   reason?: string;
 * }} PlannedFieldAnswer
 *
 * @typedef {{
 *   canSubmitSafely: boolean;
 *   answers: PlannedFieldAnswer[];
 *   unresolvedRequiredFields: Array<{ fieldId: string; label: string; reason: string }>;
 *   coverLetter: string;
 *   model?: string;
 *   metricsFlagged?: boolean;
 * }} AtsFillPlan
 *
 * @typedef {{
 *   client?: CliproxyGeminiClient;
 *   resumeData?: import('./resume-context.js').MasterResumeData | null;
 *   candidateContact?: Record<string, string>;
 *   maxChars?: number;
 * }} FormFillerOptions
 */

/**
 * Detects concrete quantitative performance metrics/percentages/ratios forbidden in authored text.
 * @param {string} text
 * @returns {boolean}
 */
export function containsForbiddenMetrics(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  return FORBIDDEN_METRIC_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * @param {CliproxyGeminiClient} client
 * @param {string} text
 * @param {string} language
 * @param {number} maxChars
 * @returns {Promise<string>}
 */
async function rewriteWithoutMetrics(client, text, language, maxChars) {
  const { text: rewritten } = await client.chatText({
    model: client.formModel,
    temperature: 0.1,
    maxTokens: 2_048,
    timeoutMs: 35_000,
    reasoningEffort: 'low',
    messages: [
      {
        role: 'system',
        content: `Rewrite the provided ${language} application text removing ALL concrete numbers used as metrics, percentages (%), multipliers (배/x), ratios, latency/throughput figures (ms/RPS/TPS/QPS), or counts of savings/improvements. Keep only factual qualitative descriptions grounded in the input. Stay under ${maxChars} characters.`,
      },
      { role: 'user', content: text },
    ],
  });
  return rewritten.slice(0, maxChars);
}

/**
 * Generates a grounded cover letter via Cliproxy Gemini Pro with automatic metric-free rewrite.
 * @param {import('./cliproxy-gemini.js').CliproxyEnv & import('./resume-context.js').ResumeContextEnv} env
 * @param {{ job: Record<string, unknown>; resumeData?: import('./resume-context.js').MasterResumeData | null; maxChars?: number; client?: CliproxyGeminiClient }} options
 * @returns {Promise<{ text: string; model: string; metricsFlagged: boolean }>}
 */
export async function generateGroundedCoverLetter(env, options) {
  const client = options.client ?? new CliproxyGeminiClient(env);
  if (!client.isConfigured()) {
    throw new Error('CLIPROXY_API_KEY is not configured');
  }

  const job = options.job || {};
  const resumeData =
    options.resumeData === undefined ? await loadMasterResumeData(env) : options.resumeData;
  const resumeSummary = summarizeMasterResume(resumeData);
  const source = String(job.source || job.platform || '').toLowerCase();
  const isKorean =
    KOREAN_PLATFORMS.has(source) || /[가-힣]/.test(String(job.position || job.description || ''));
  const lang = isKorean ? 'Korean' : 'English';
  const maxChars = Math.max(200, options.maxChars ?? 1_200);
  const screening =
    job.llmScreening && typeof job.llmScreening === 'object'
      ? /** @type {{ tailoredAngle?: string }} */ (job.llmScreening)
      : null;

  const prompt = [
    `Write a concise, grounded cover letter in ${lang} (max ${maxChars} chars) for:`,
    `- Company: ${String(job.company || 'Unknown')}`,
    `- Position: ${String(job.position || job.title || 'Unknown')}`,
    job.description ? `- Job Description: ${String(job.description).slice(0, 1_500)}` : '',
    screening?.tailoredAngle ? `- Recommended Angle: ${screening.tailoredAngle}` : '',
    resumeSummary.summary ? `- Candidate Summary: ${resumeSummary.summary}` : '',
    resumeSummary.skills ? `- Verified Skills: ${resumeSummary.skills}` : '',
    resumeSummary.experience ? `- Verified Experience:\n${resumeSummary.experience}` : '',
    resumeSummary.certifications ? `- Certifications: ${resumeSummary.certifications}` : '',
    '',
    'Rules: strictly factual from verified resume above; NO percentages (%), NO ratios, NO multipliers, NO latency/throughput numbers, NO fabricated tools or degrees.',
  ]
    .filter(Boolean)
    .join('\n');

  const initial = await client.chatText({
    model: client.formModel,
    temperature: 0.25,
    maxTokens: 2_048,
    timeoutMs: 35_000,
    reasoningEffort: 'low',
    messages: [
      {
        role: 'system',
        content:
          'You write concise, honest job application cover letters grounded solely in the supplied resume facts. Never fabricate skills, degrees, or concrete performance metrics.',
      },
      { role: 'user', content: prompt },
    ],
  });

  let text = initial.text.slice(0, maxChars);
  let metricsFlagged = containsForbiddenMetrics(text);
  if (metricsFlagged) {
    text = await rewriteWithoutMetrics(client, text, lang, maxChars);
    metricsFlagged = containsForbiddenMetrics(text);
  }

  return { text, model: initial.model, metricsFlagged };
}

/**
 * Plans ATS form field values from verified resume/contact data and enforces safety gates in code.
 * @param {import('./cliproxy-gemini.js').CliproxyEnv & import('./resume-context.js').ResumeContextEnv} env
 * @param {{ job: Record<string, unknown>; formSchema: AtsFormSchema } & FormFillerOptions} options
 * @returns {Promise<AtsFillPlan>}
 */
export async function planAtsFormFill(env, options) {
  const client = options.client ?? new CliproxyGeminiClient(env);
  if (!options.client && !isCliproxyConfigured(env)) {
    return {
      canSubmitSafely: false,
      answers: [],
      unresolvedRequiredFields: (options.formSchema?.fields || [])
        .filter((f) => f.required)
        .map((f) => ({
          fieldId: f.fieldId,
          label: f.label || f.name || f.fieldId,
          reason: 'CLIPROXY_API_KEY is not configured',
        })),
      coverLetter: '',
    };
  }

  const resumeData =
    options.resumeData === undefined ? await loadMasterResumeData(env) : options.resumeData;
  const candidateContact = options.candidateContact ?? extractCandidateContact(resumeData);
  const resumeSummary = summarizeMasterResume(resumeData);
  const fields = Array.isArray(options.formSchema?.fields) ? options.formSchema.fields : [];

  const fieldCatalog = fields.map((field) => ({
    fieldId: field.fieldId,
    name: field.name || '',
    label: field.label || '',
    type: field.type || 'text',
    required: field.required === true,
    options: Array.isArray(field.options) ? field.options.slice(0, 30) : undefined,
    placeholder: field.placeholder || '',
    maxLength: field.maxLength,
  }));

  const prompt = [
    '## Job',
    `Company: ${String(options.job?.company || 'Unknown')}`,
    `Position: ${String(options.job?.position || options.job?.title || 'Unknown')}`,
    `Description: ${String(options.job?.description || options.formSchema?.jobDescriptionSnippet || '').slice(0, 1_500)}`,
    '',
    '## Verified Contact Info',
    JSON.stringify(candidateContact),
    '',
    '## Verified Resume Summary',
    JSON.stringify(resumeSummary),
    '',
    '## Form Fields',
    JSON.stringify(fieldCatalog),
    '',
    'Rules:',
    '1. Answer ONLY from Verified Contact Info and Verified Resume Summary.',
    '2. For checkbox consent fields: check ONLY required privacy/application consents; NEVER check optional marketing/promotion/sensitive-info consents (set false or omit).',
    '3. If a required field asks for unknown data (resident number, unconfigured salary expectation, visa/work sponsorship, referral name, demographic data, or unverifiable experience), DO NOT guess — list it in unresolvedRequiredFields.',
    '4. For free-text answers and coverLetter: NO percentages (%), NO ratios, NO multipliers, NO latency/throughput numbers.',
    '5. Return JSON: { "answers": [{ "fieldId": string, "value": string|boolean, "confidence": number, "reason": string }], "unresolvedRequiredFields": [{ "fieldId": string, "label": string, "reason": string }], "coverLetter": string }',
  ].join('\n');

  const response = await client.chatJson({
    model: client.formModel,
    temperature: 0.1,
    maxTokens: 4_096,
    timeoutMs: 45_000,
    reasoningEffort: 'low',
    messages: [
      {
        role: 'system',
        content:
          'You map job application form fields strictly to verified candidate facts. Never fabricate credentials, answers, salaries, or performance metrics. Return JSON only.',
      },
      { role: 'user', content: prompt },
    ],
  });

  const fieldById = new Map(fields.map((field) => [field.fieldId, field]));
  const rawAnswers = Array.isArray(response.data.answers) ? response.data.answers : [];
  /** @type {PlannedFieldAnswer[]} */
  const answers = [];
  /** @type {Set<string>} */
  const answeredIds = new Set();
  /** @type {Array<{ fieldId: string; label: string; reason: string }>} */
  const unresolved = Array.isArray(response.data.unresolvedRequiredFields)
    ? response.data.unresolvedRequiredFields
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          fieldId: String(item.fieldId || ''),
          label: String(item.label || item.fieldId || ''),
          reason: String(item.reason || 'Cannot answer safely from resume'),
        }))
        .filter((item) => item.fieldId)
    : [];
  const unresolvedIds = new Set(unresolved.map((item) => item.fieldId));

  let metricsFlagged = false;
  for (const raw of rawAnswers) {
    if (!raw || typeof raw !== 'object') continue;
    const fieldId = String(raw.fieldId || '');
    const schema = fieldById.get(fieldId);
    if (!schema) continue;

    // Hard code guard: never check optional checkboxes; flag sensitive/marketing required ones.
    const isCheckbox = schema.type === 'checkbox';
    const labelText = `${schema.label || ''} ${schema.name || ''} ${schema.placeholder || ''}`;
    if (isCheckbox && schema.required !== true) {
      answers.push({
        fieldId,
        selector: schema.selector,
        name: schema.name,
        label: schema.label,
        type: schema.type,
        value: false,
        confidence: 1,
        reason: 'Optional checkbox left unchecked by policy',
      });
      answeredIds.add(fieldId);
      continue;
    }

    let value = raw.value;
    if (isCheckbox) {
      if (schema.required === true && SENSITIVE_CONSENT_PATTERN.test(labelText)) {
        if (!unresolvedIds.has(fieldId)) {
          unresolved.push({
            fieldId,
            label: schema.label || schema.name || fieldId,
            reason: 'Required sensitive/marketing consent requires manual confirmation',
          });
          unresolvedIds.add(fieldId);
        }
        continue;
      }
      value = value === true || value === 'true';
      if (schema.required === true && value !== true) {
        if (!unresolvedIds.has(fieldId)) {
          unresolved.push({
            fieldId,
            label: schema.label || schema.name || fieldId,
            reason: 'Required checkbox not confirmed',
          });
          unresolvedIds.add(fieldId);
        }
        continue;
      }
    } else {
      value = value == null ? '' : String(value).trim();
      if (!value) continue;
      if (schema.maxLength && schema.maxLength > 0 && value.length > schema.maxLength) {
        value = value.slice(0, schema.maxLength);
      }
      const isFreeTextField =
        (schema.type === 'textarea' || schema.type === 'text' || !schema.type) &&
        !SKIP_METRIC_FIELD_HINT.test(labelText);
      if (isFreeTextField && containsForbiddenMetrics(value)) {
        const isKorean = /[가-힣]/.test(value);
        value = await rewriteWithoutMetrics(
          client,
          value,
          isKorean ? 'Korean' : 'English',
          schema.maxLength && schema.maxLength > 0 ? schema.maxLength : 1_000
        );
        if (containsForbiddenMetrics(value)) {
          metricsFlagged = true;
        }
      }
      if (
        Array.isArray(schema.options) &&
        schema.options.length > 0 &&
        !schema.options.includes(value)
      ) {
        const match = schema.options.find(
          (opt) => opt.toLowerCase() === String(value).toLowerCase()
        );
        if (match) {
          value = match;
        } else if (schema.required === true) {
          if (!unresolvedIds.has(fieldId)) {
            unresolved.push({
              fieldId,
              label: schema.label || schema.name || fieldId,
              reason: `Value "${value.slice(0, 40)}" does not match allowed options`,
            });
            unresolvedIds.add(fieldId);
          }
          continue;
        } else {
          continue;
        }
      }
    }

    const confidence = Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : 0.7;
    if (schema.required === true && confidence < 0.6) {
      if (!unresolvedIds.has(fieldId)) {
        unresolved.push({
          fieldId,
          label: schema.label || schema.name || fieldId,
          reason: `Low confidence (${confidence.toFixed(2)}) for required field`,
        });
        unresolvedIds.add(fieldId);
      }
      continue;
    }

    answers.push({
      fieldId,
      selector: schema.selector,
      name: schema.name,
      label: schema.label,
      type: schema.type,
      value,
      confidence,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 120) : undefined,
    });
    answeredIds.add(fieldId);
  }

  for (const field of fields) {
    if (field.type === 'checkbox' && field.required !== true && !answeredIds.has(field.fieldId)) {
      answers.push({
        fieldId: field.fieldId,
        selector: field.selector,
        name: field.name,
        label: field.label,
        type: field.type,
        value: false,
        confidence: 1,
        reason: 'Optional checkbox forced unchecked by policy',
      });
      answeredIds.add(field.fieldId);
      continue;
    }
    const labelText = `${field.label || ''} ${field.name || ''} ${field.placeholder || ''}`;
    if (
      field.type === 'checkbox' &&
      field.required === true &&
      SENSITIVE_CONSENT_PATTERN.test(labelText) &&
      !unresolvedIds.has(field.fieldId)
    ) {
      unresolved.push({
        fieldId: field.fieldId,
        label: field.label || field.name || field.fieldId,
        reason: 'Required sensitive/marketing consent requires manual confirmation',
      });
      unresolvedIds.add(field.fieldId);
      continue;
    }
    if (field.required === true && field.type !== 'file' && !answeredIds.has(field.fieldId)) {
      if (!unresolvedIds.has(field.fieldId)) {
        unresolved.push({
          fieldId: field.fieldId,
          label: field.label || field.name || field.fieldId,
          reason: 'Required field missing verified answer',
        });
        unresolvedIds.add(field.fieldId);
      }
    }
  }

  let coverLetter =
    typeof response.data.coverLetter === 'string' ? response.data.coverLetter.trim() : '';
  if (coverLetter && containsForbiddenMetrics(coverLetter)) {
    const isKorean = /[가-힣]/.test(coverLetter);
    coverLetter = await rewriteWithoutMetrics(
      client,
      coverLetter,
      isKorean ? 'Korean' : 'English',
      1_200
    );
    if (containsForbiddenMetrics(coverLetter)) {
      metricsFlagged = true;
    }
  }

  return {
    canSubmitSafely: unresolved.length === 0 && !metricsFlagged,
    answers,
    unresolvedRequiredFields: unresolved,
    coverLetter,
    model: response.model,
    metricsFlagged,
  };
}
