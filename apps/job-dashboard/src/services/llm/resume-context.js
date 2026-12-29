const MASTER_RESUME_CONTENT_PATH = 'packages/data/resumes/master/resume_data.json';

const CANONICAL_KO_PDF_PATHS = [
  'packages/data/resumes/master/resume_full_public.pdf',
  'apps/portfolio/assets/resume-full.pdf',
  'packages/data/resumes/master/resume_final.pdf',
  'apps/portfolio/assets/resume.pdf',
];

const CANONICAL_EN_PDF_PATHS = [
  'packages/data/resumes/master/resume_en.pdf',
  'apps/portfolio/assets/resume-en.pdf',
  ...CANONICAL_KO_PDF_PATHS,
];

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       first(): Promise<Record<string, unknown> | null>;
 *     };
 *     first?(): Promise<Record<string, unknown> | null>;
 *   };
 * }} ResumeContextDb
 *
 * @typedef {{
 *   JOB_DB?: ResumeContextDb;
 *   [key: string]: unknown;
 * }} ResumeContextEnv
 *
 * @typedef {{
 *   name?: string;
 *   email?: string;
 *   phone?: string;
 *   location?: string;
 *   address?: string;
 *   github?: string;
 *   blog?: string;
 *   linkedin?: string;
 *   website?: string;
 *   [key: string]: unknown;
 * }} ResumePersonal
 *
 * @typedef {{
 *   company?: string;
 *   role?: string;
 *   position?: string;
 *   period?: string;
 *   startDate?: string;
 *   endDate?: string;
 *   description?: string;
 *   highlights?: string[];
 *   [key: string]: unknown;
 * }} ResumeCareer
 *
 * @typedef {{
 *   personal?: ResumePersonal;
 *   contact?: ResumePersonal;
 *   summary?:
 *     | string
 *     | {
 *         profileStatement?: string;
 *         totalExperience?: string;
 *         expertise?: unknown[];
 *         coreCompetencies?: unknown[];
 *         [key: string]: unknown;
 *       };
 *   careers?: ResumeCareer[];
 *   experience?: ResumeCareer[];
 *   skills?: Record<string, { items?: Array<{ name?: string }> }> | Array<{ name?: string } | string>;
 *   education?: Array<Record<string, unknown>> | Record<string, unknown>;
 *   certifications?: Array<Record<string, unknown> | string>;
 *   projects?: Array<Record<string, unknown>>;
 *   [key: string]: unknown;
 * }} MasterResumeData
 *
 * @typedef {{
 *   filename: string;
 *   mimeType: string;
 *   base64: string;
 *   path: string;
 * }} ResumePdfAttachment
 */

/**
 * @param {unknown} raw
 * @returns {Uint8Array | null}
 */
function toUint8Array(raw) {
  if (raw == null) return null;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) return Uint8Array.from(raw);
  if (typeof raw === 'string') return new TextEncoder().encode(raw);
  return null;
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * @param {unknown} raw
 * @returns {MasterResumeData | null}
 */
function parseResumeJson(raw) {
  if (!raw) return null;
  try {
    if (typeof raw === 'string') {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? /** @type {MasterResumeData} */ (parsed)
        : null;
    }
    const bytes = toUint8Array(raw);
    if (!bytes) return null;
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? /** @type {MasterResumeData} */ (parsed)
      : null;
  } catch {
    return null;
  }
}

/**
 * Loads the master resume JSON from D1 `resumes` (`id = 'master'`), falling back to
 * `content_files` (`packages/data/resumes/master/resume_data.json`).
 * @param {ResumeContextEnv | null | undefined} env
 * @returns {Promise<MasterResumeData | null>}
 */
export async function loadMasterResumeData(env) {
  const db = env?.JOB_DB;
  if (!db) return null;

  try {
    const resumeRow = await db
      .prepare('SELECT data FROM resumes WHERE id = ?')
      .bind('master')
      .first();
    const fromResumes = parseResumeJson(resumeRow?.data);
    if (fromResumes) return fromResumes;
  } catch (error) {
    console.warn(
      '[llm/resume-context] resumes table read failed:',
      error instanceof Error ? error.message : String(error)
    );
  }

  try {
    const contentRow = await db
      .prepare('SELECT body FROM content_files WHERE path = ?')
      .bind(MASTER_RESUME_CONTENT_PATH)
      .first();
    return parseResumeJson(contentRow?.body);
  } catch (error) {
    console.warn(
      '[llm/resume-context] content_files resume read failed:',
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}

/**
 * @param {MasterResumeData['skills']} skills
 * @returns {string[]}
 */
function extractSkillNames(skills) {
  if (!skills) return [];
  if (Array.isArray(skills)) {
    return skills
      .map((item) => (typeof item === 'string' ? item : item?.name))
      .filter(
        /** @returns {value is string} */ (value) =>
          typeof value === 'string' && value.trim().length > 0
      )
      .map((value) => value.trim());
  }
  return Object.values(skills)
    .flatMap((category) => (Array.isArray(category?.items) ? category.items : []))
    .map((item) => item?.name)
    .filter(
      /** @returns {value is string} */ (value) =>
        typeof value === 'string' && value.trim().length > 0
    )
    .map((value) => value.trim());
}

/**
 * @param {MasterResumeData['education']} rawEducation
 * @returns {string}
 */
function formatEducationSummary(rawEducation) {
  const entries = Array.isArray(rawEducation)
    ? rawEducation
    : rawEducation && typeof rawEducation === 'object'
      ? [rawEducation]
      : [];
  return entries
    .slice(0, 4)
    .map((edu) => {
      if (!edu || typeof edu !== 'object') return '';
      const period =
        typeof edu.period === 'string' && edu.period.trim()
          ? edu.period.trim()
          : [edu.startDate, edu.endDate]
              .filter((part) => typeof part === 'string' && part.trim())
              .join('~');
      return [
        edu.school || edu.institution,
        edu.major || edu.field,
        edu.degree || edu.schoolType,
        edu.status || period,
      ]
        .filter((part) => typeof part === 'string' && part.trim())
        .join(' ');
    })
    .filter(Boolean)
    .join('; ');
}

/**
 * @param {MasterResumeData['summary']} rawSummary
 * @returns {string}
 */
function formatResumeSummaryText(rawSummary) {
  if (typeof rawSummary === 'string') return rawSummary.trim().slice(0, 500);
  if (!rawSummary || typeof rawSummary !== 'object' || Array.isArray(rawSummary)) return '';
  /** @type {string[]} */
  const parts = [];
  if (typeof rawSummary.profileStatement === 'string' && rawSummary.profileStatement.trim()) {
    parts.push(rawSummary.profileStatement.trim());
  }
  if (typeof rawSummary.totalExperience === 'string' && rawSummary.totalExperience.trim()) {
    parts.push(`총 경력: ${rawSummary.totalExperience.trim()}`);
  }
  if (Array.isArray(rawSummary.expertise)) {
    const items = rawSummary.expertise
      .filter(
        /** @returns {item is string} */ (item) =>
          typeof item === 'string' && item.trim().length > 0
      )
      .map((item) => item.trim())
      .slice(0, 6);
    if (items.length > 0) parts.push(`전문 분야: ${items.join(', ')}`);
  }
  if (Array.isArray(rawSummary.coreCompetencies)) {
    const items = rawSummary.coreCompetencies
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const rec = /** @type {{ title?: unknown; name?: unknown; description?: unknown }} */ (
            item
          );
          const label = rec.title || rec.name || rec.description;
          return typeof label === 'string' ? label.trim() : '';
        }
        return '';
      })
      .filter(Boolean)
      .slice(0, 5);
    if (items.length > 0) parts.push(`핵심 역량: ${items.join(', ')}`);
  }
  return parts.join(' | ').slice(0, 500);
}

/**
 * Produces a compact, factual prompt summary of the master resume without contact secrets.
 * @param {MasterResumeData | null | undefined} data
 * @returns {{ skills: string; experience: string; education: string; certifications: string; summary: string }}
 */
export function summarizeMasterResume(data) {
  if (!data || typeof data !== 'object') {
    return { skills: '', experience: '', education: '', certifications: '', summary: '' };
  }
  const skills = [...new Set(extractSkillNames(data.skills))].slice(0, 60).join(', ');
  const careerList = Array.isArray(data.careers)
    ? data.careers
    : Array.isArray(data.experience)
      ? data.experience
      : [];
  const experience = careerList
    .slice(0, 8)
    .map((career) => {
      const title = [career.company, career.role || career.position].filter(Boolean).join(' / ');
      const period = career.period || [career.startDate, career.endDate].filter(Boolean).join('~');
      const highlights = Array.isArray(career.highlights)
        ? career.highlights.slice(0, 3).join('; ')
        : typeof career.description === 'string'
          ? career.description.slice(0, 200)
          : '';
      return [title, period ? `(${period})` : '', highlights].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join('\n');

  const education = formatEducationSummary(data.education);

  const certifications = (Array.isArray(data.certifications) ? data.certifications : [])
    .slice(0, 10)
    .map((cert) =>
      typeof cert === 'string' ? cert.trim() : String(cert?.name || cert?.title || '').trim()
    )
    .filter(Boolean)
    .join(', ');

  const summary = formatResumeSummaryText(data.summary);
  return { skills, experience, education, certifications, summary };
}

/**
 * Extracts non-sensitive contact/identity metadata strictly from master resume data.
 * Merges `personal` and top-level `contact`, preferring `personal` when both define a key.
 * @param {MasterResumeData | null | undefined} data
 * @returns {Record<string, string>}
 */
export function extractCandidateContact(data) {
  const personal =
    data?.personal && typeof data.personal === 'object' && !Array.isArray(data.personal)
      ? data.personal
      : {};
  const contactSection =
    data?.contact && typeof data.contact === 'object' && !Array.isArray(data.contact)
      ? data.contact
      : {};
  /** @type {Record<string, string>} */
  const contact = {};
  for (const key of [
    'name',
    'email',
    'phone',
    'location',
    'address',
    'github',
    'blog',
    'linkedin',
    'website',
    'portfolio',
  ]) {
    const primary = typeof personal[key] === 'string' ? personal[key].trim() : '';
    const fallback = typeof contactSection[key] === 'string' ? contactSection[key].trim() : '';
    const value = primary || fallback;
    if (value) {
      contact[key] = value;
    }
  }
  if (!contact.website && contact.portfolio) {
    contact.website = contact.portfolio;
  }
  return contact;
}

/**
 * Loads a resume PDF attachment from D1 `content_files` encoded as base64.
 * Falls back strictly to canonical master resume PDF paths (never arbitrary `applications/` or `resume-ja.pdf`).
 * @param {ResumeContextEnv | null | undefined} env
 * @param {string} [preferredPath]
 * @param {{ language?: 'ko' | 'en' }} [options]
 * @returns {Promise<ResumePdfAttachment | null>}
 */
export async function loadResumePdfAttachment(env, preferredPath, options = {}) {
  const db = env?.JOB_DB;
  if (!db) return null;

  const candidates = [];
  if (typeof preferredPath === 'string' && preferredPath.trim()) {
    candidates.push(preferredPath.trim());
  }
  const allowlist = options.language === 'en' ? CANONICAL_EN_PDF_PATHS : CANONICAL_KO_PDF_PATHS;
  for (const p of allowlist) {
    if (!candidates.includes(p)) candidates.push(p);
  }

  try {
    /** @type {Record<string, unknown> | null} */
    let row = null;
    for (const candidatePath of candidates) {
      const candidateRow = await db
        .prepare('SELECT path, body, content_type FROM content_files WHERE path = ?')
        .bind(candidatePath)
        .first();
      if (candidateRow?.body && typeof candidateRow.path === 'string') {
        row = candidateRow;
        break;
      }
    }
    if (!row?.body || typeof row.path !== 'string') return null;
    const bytes = toUint8Array(row.body);
    if (!bytes || bytes.length === 0) return null;
    const filename = row.path.split('/').pop() || 'resume.pdf';
    return {
      filename,
      mimeType:
        typeof row.content_type === 'string' && row.content_type
          ? row.content_type
          : 'application/pdf',
      base64: bytesToBase64(bytes),
      path: row.path,
    };
  } catch (error) {
    console.warn(
      '[llm/resume-context] resume PDF attachment lookup failed:',
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}
