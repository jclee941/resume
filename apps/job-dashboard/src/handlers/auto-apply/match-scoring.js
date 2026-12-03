/**
 * Multi-factor weighted match scoring for job listings.
 *
 * Scoring breakdown (max 100):
 *   Base:               5 pts
 *   Skills match:      40 pts when preferredCompanies is configured, or 60 pts when empty
 *                      (share of the configured skills mentioned; a Korean synonym such as
 *                      자동화 counts as its skill, see skill-synonyms.js)
 *   Preferred company: 20 pts (redistributed into Skills match when preferredCompanies is empty)
 *   Experience fit:    15 pts (exact fit) or 10 pts (near fit)
 *   Location match:    10 pts
 *   Freshness:         10 pts (≤3d) / 7 (≤7d) / 5 (≤14d) / 2 (older)
 *
 * Excluded companies, excluded title keywords and, when excludeDegreeRequired is set,
 * postings that require a bachelor's degree return 0 immediately.
 */

import { companyKey } from './duplicate-company.js';
import { extractRequiredYears } from './experience-years.js';
import { skillTermGroups } from './skill-synonyms.js';

const SKILL_SATURATION_COUNT = 5;

/**
 * Normalize a skill name for comparison.
 * Strips dots, lowercases, and resolves common aliases.
 * @param {string} skill
 * @returns {string}
 */
export function normalizeSkillName(skill) {
  const normalized = String(skill || '')
    .toLowerCase()
    .replace(/\./g, '')
    .trim();

  /** @type {Record<string, string>} */
  const aliases = {
    reactjs: 'react',
    vuejs: 'vue',
    nextjs: 'nextjs',
    nodejs: 'nodejs',
    expressjs: 'express',
    ts: 'typescript',
    js: 'javascript',
  };

  return aliases[normalized] || normalized;
}

/**
 * @typedef {Object} ScorableJob
 * @property {string} [company]
 * @property {string} [position]
 * @property {string} [description]
 * @property {string | number} [experience]
 * @property {string} [location]
 * @property {string | number | Date} [postedAt]
 */

/**
 * @typedef {Object} MatchScoringConfig
 * @property {readonly string[]} [skills]
 * @property {readonly string[]} [preferredCompanies]
 * @property {readonly string[]} [excludeCompanies]
 * @property {readonly string[]} [excludeTitleKeywords] title terms of roles not to apply for
 * @property {boolean} [excludeDegreeRequired] skip postings that require a bachelor's degree
 * @property {number} [experienceYears]
 * @property {readonly string[]} [preferredLocations]
 */

/**
 * Apply mandatory exclusions independently of a listing's supplied or calculated score.
 * @param {ScorableJob} job
 * @param {MatchScoringConfig} config
 * @returns {boolean}
 */
export function isJobEligible(job, config) {
  const company = (job.company || '').toLowerCase();

  if (config.excludeCompanies?.some((excluded) => matchesExcludedCompany(company, excluded))) {
    return false;
  }
  if (hasExcludedTitle(job.position, config.excludeTitleKeywords)) return false;
  return !(
    config.excludeDegreeRequired && requiresDegree(`${job.position || ''} ${job.description || ''}`)
  );
}

/**
 * Match an excluded company name directly or after stripping legal-form suffixes and whitespace
 * so variations such as ㈜ or (주) match consistently.
 * @param {string} company lowercased candidate company name
 * @param {unknown} excluded configured exclusion pattern
 * @returns {boolean}
 */
function matchesExcludedCompany(company, excluded) {
  const raw = String(excluded || '')
    .trim()
    .toLowerCase();
  if (!raw) return false;
  if (company.includes(raw)) return true;
  const candidateKey = companyKey(company);
  const excludedKey = companyKey(raw);
  return Boolean(candidateKey && excludedKey && candidateKey.includes(excludedKey));
}

/**
 * Calculate a weighted match score for a job listing.
 * @param {ScorableJob} job - Job listing with position, company, description, etc.
 * @param {MatchScoringConfig} config - Scoring configuration
 * @returns {number} Score 0-100
 */
export function calculateMatchScore(job, config) {
  if (!isJobEligible(job, config)) return 0;
  const company = (job.company || '').toLowerCase();
  const preferredCompanies = Array.isArray(config.preferredCompanies)
    ? config.preferredCompanies
        .map((preferred) =>
          String(preferred || '')
            .trim()
            .toLowerCase()
        )
        .filter(Boolean)
    : [];
  const skillsWeight = preferredCompanies.length > 0 ? 40 : 60;
  let score = 5;

  // --- Skills match (up to 40 pts, or 60 pts when no preferred companies are configured) ---
  const textForMatching = `${job.position || ''} ${job.description || ''}`;
  const normalizedText = normalizeSkillName(textForMatching).replace(/\s+/g, ' ');

  const requiredSkills = Array.isArray(config.skills) ? config.skills : [];
  const skillGroups = skillTermGroups(
    requiredSkills.map((skill) => normalizeSkillName(skill)).filter(Boolean)
  );
  if (skillGroups.length > 0) {
    const matchedGroups = skillGroups.filter((terms) =>
      terms.some((term) => mentionsTerm(normalizedText, term))
    );
    const denominator = Math.min(skillGroups.length, SKILL_SATURATION_COUNT);
    score += Math.min(1, matchedGroups.length / denominator) * skillsWeight;
  }

  // --- Preferred companies (20 pts) ---
  if (preferredCompanies.some((preferred) => company.includes(preferred))) {
    score += 20;
  }

  // --- Experience fit (up to 15 pts) ---
  if (typeof config.experienceYears === 'number' && Number.isFinite(config.experienceYears)) {
    const required = extractRequiredYears(job);

    if (required) {
      const { min: minYears, max: maxYears } = required;
      const years = config.experienceYears;
      const exactFit = years >= minYears && years <= maxYears;
      const nearFit = years >= minYears - 2 && years <= maxYears + 2;

      if (exactFit) {
        score += 15;
      } else if (nearFit) {
        score += 10;
      }
    }
  }

  // --- Location match (10 pts) ---
  if (Array.isArray(config.preferredLocations) && config.preferredLocations.length > 0) {
    const location = (job.location || '').toLowerCase();
    if (
      config.preferredLocations.some((preferredLocation) =>
        location.includes(String(preferredLocation || '').toLowerCase())
      )
    ) {
      score += 10;
    }
  }

  // --- Freshness (up to 10 pts) ---
  const postedDate = job.postedAt ? new Date(job.postedAt) : null;
  const isValidPostedDate = postedDate && !Number.isNaN(postedDate.getTime());
  if (isValidPostedDate) {
    const ageInDays = (Date.now() - postedDate.getTime()) / (1000 * 60 * 60 * 24);
    if (ageInDays <= 3) {
      score += 10;
    } else if (ageInDays <= 7) {
      score += 7;
    } else if (ageInDays <= 14) {
      score += 5;
    } else {
      score += 2;
    }
  } else {
    score += 2;
  }

  return Math.min(100, Math.round(score));
}

/**
 * @param {string | undefined} position
 * @param {readonly string[] | undefined} keywords
 * @returns {boolean}
 */
function hasExcludedTitle(position, keywords) {
  if (!keywords?.length) return false;
  const title = normalizeSkillName(position || '').replace(/\s+/g, ' ');
  return keywords.some((keyword) => matchesExcludedTerm(title, normalizeSkillName(keyword)));
}

/**
 * Matches an excluded title term while avoiding Korean compound false positives such as
 * "하이브리드" matching "리드" or "리더기" matching "리더".
 * @param {string} title
 * @param {string} term
 * @returns {boolean}
 */
function matchesExcludedTerm(title, term) {
  if (!term) return false;
  if (term === '리드') return /(?<!하이브|그|솔)리드/.test(title);
  if (term === '리더') return /(?<!브)리더(?!기)/.test(title);
  return mentionsTerm(title, term);
}

const DEGREE_REQUIRED =
  /(학사|대졸)[^.\n]{0,12}?(이상|필수|소지)|(4년제|대학교?)\s*(대학교?\s*)?졸업\s*(자|이상|필수)|bachelor'?s?\s+degree/gi;
const DEGREE_NOT_REQUIRED = /학력\s*무관|학력\s*제한\s*없/i;
// Equivalent-experience wording only waives the degree clause it appears in; a parenthetical
// stays inside its clause, and 동등 must name experience or education (not 동등한 처우).
const CLAUSE_WAIVED =
  /동등\s*(?:한|이상의?)?\s*(?:경력|경험|학력|자격|실무)|준하는|or\s+equivalent|equivalent\s+(?:experience|education|work)/i;
const PREFERRED_AFTER = /^\s*(?:(?:졸업|소지)자?|학위)?\s*우대/;

/**
 * A bachelor's-degree requirement. It is waived by 학력무관, or by 동등/or equivalent in the
 * same clause. A degree followed directly by 우대 is only a preference, and a preference for
 * another degree (석사 이상 우대) never waives a mandatory clause (학사 이상 필수).
 * @param {string} text posting title and description
 * @returns {boolean}
 */
export function requiresDegree(text) {
  if (DEGREE_NOT_REQUIRED.test(text)) return false;
  return text
    .split(/[,;/|•·.\n]|\s(?:및|그리고|and)\s/)
    .some(
      (clause) =>
        !CLAUSE_WAIVED.test(clause) &&
        [...clause.matchAll(DEGREE_REQUIRED)].some(
          (hit) => !PREFERRED_AFTER.test(clause.slice(hit.index + hit[0].length))
        )
    );
}

/**
 * @param {string} text normalized posting text
 * @param {string} term normalized skill term
 * @returns {boolean}
 */
function mentionsTerm(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
}
