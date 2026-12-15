/**
 * Data processing utilities for worker generation
 * @module data-processor
 */

const crypto = require('crypto');
const { generateCaseStudies } = require('./cards/case-studies');
const { buildProjectRolePaths } = require('./hero-content');

const { TEMPLATE_CACHE } = require('./config');
const { validatePortfolioData } = require('./validators');
const { calculateDataHash } = require('./content-hashing');
const { ownerIdentityFromPortfolioData } = require('./owner-identity');
const {
  generateResumeCards,
  generateCareerSection,
  generateSkillDomainCards,
  generateResumeDescription,
  generateProjectCards,
  generateCertificationCards,
  generateSkillsList,
  generateHeroContent,
  generateInfrastructureCards,
  generateContactGrid,
  generateAboutContent,
  generateProfileBento,
  generateAchievementsSection,
  generateExpertiseSection,
  generateCoverLetterSection,
  generateProjectSchemasHtml,
  generateHeroPortrait,
  generateHeroTrust,
  generateLabDemos,
} = require('./cards');

/**
 * @typedef {Object} Dashboard
 * @property {string} name - Dashboard name
 * @property {string} url - Dashboard URL
 */

/**
 * @typedef {Object} Project
 * @property {string} icon - Emoji icon for the project
 * @property {string} title - Project title
 * @property {string} tech - Technology stack
 * @property {string} description - Project description
 * @property {Dashboard[]} [dashboards] - Array of dashboards (for Grafana project)
 * @property {string} [documentationUrl] - Documentation URL
 * @property {string} [liveUrl] - Live demo URL
 * @property {string} [repoUrl] - Repository URL (GitHub/GitLab)
 */

/**
 * Validate source data and build reusable HTML fragments.
 * @param {{projectDataRaw: string, projectDataEnRaw?: string, projectDataJaRaw?: string, profilePhotoBuffer?: Buffer, logger: {log: Function}}} options - Data processing options.
 * @returns {{projectData: { resume: unknown[], projects: unknown[] }, dataHash: string, templates: Record<string, string>, sharedCases: import('./cards/case-studies').SharedCase[]}} Processed data payload.
 */
function processProjectData({
  projectDataRaw,
  projectDataEnRaw,
  projectDataJaRaw,
  profilePhotoBuffer,
  logger,
}) {
  // Served from assets/ via the /assets/* route; the content hash busts the immutable cache.
  const photoVersion = profilePhotoBuffer
    ? crypto.createHash('sha256').update(profilePhotoBuffer).digest('hex').slice(0, 12)
    : '';
  const photo = photoVersion ? `/assets/profile-photo.jpg?v=${photoVersion}` : undefined;
  const projectData = JSON.parse(projectDataRaw);
  const projectDataEn = projectDataEnRaw ? JSON.parse(projectDataEnRaw) : null;
  const projectDataJa = projectDataJaRaw ? JSON.parse(projectDataJaRaw) : null;
  const identity = ownerIdentityFromPortfolioData({
    ko: projectDataRaw,
    en: projectDataEnRaw,
    ja: projectDataJaRaw,
  });

  logger.log('🔍 Validating data.json...');
  validatePortfolioData(projectData, { logger });

  const dataHash = calculateDataHash(projectData);
  if (TEMPLATE_CACHE.dataHash !== dataHash) {
    logger.log('📝 Data changed, regenerating templates...');
    /** @type {{ dataHash: string | null }} */ (TEMPLATE_CACHE).dataHash = dataHash;
  }

  const projectsEn = projectDataEn?.projects || projectData.projectsEn || projectData.projects;
  const projectsJa = projectDataJa?.projects || projectData.projects;
  /** @type {import('./cards/case-studies').SharedCase[]} */
  const sharedCases = [];
  const templates = {
    projectRolePathsHtml: buildProjectRolePaths('ko', projectData),
    projectRolePathsEnHtml: buildProjectRolePaths('en', projectDataEn || projectData),
    projectRolePathsJaHtml: buildProjectRolePaths('ja', projectDataJa || projectData),
    caseStudiesHtml: generateCaseStudies(projectData, 'ko', sharedCases),
    caseStudiesEnHtml: generateCaseStudies(projectDataEn || projectData, 'en', sharedCases),
    caseStudiesJaHtml: generateCaseStudies(projectDataJa || projectData, 'ja', sharedCases),
    resumeCardsHtml: generateCareerSection(
      projectData.careers,
      'ko',
      generateResumeCards(projectData.resume, dataHash)
    ),
    projectCardsHtml: generateProjectCards(projectData.projects, dataHash),
    resumeCardsEnHtml: generateCareerSection(
      projectDataEn && projectDataEn.careers,
      'en',
      generateResumeCards(
        (projectDataEn && projectDataEn.resume) || projectData.resumeEn || projectData.resume,
        `${dataHash}:en-resume`
      )
    ),
    projectCardsEnHtml: generateProjectCards(projectsEn, `${dataHash}:en-projects`),
    resumeCardsJaHtml: generateCareerSection(
      projectDataJa && projectDataJa.careers,
      'ja',
      generateResumeCards(
        (projectDataJa && projectDataJa.resume) || projectData.resume,
        `${dataHash}:ja-resume`
      )
    ),
    projectCardsJaHtml: generateProjectCards(projectsJa, `${dataHash}:ja-projects`),
    projectSchemasHtml: generateProjectSchemasHtml(projectData.projects, identity),
    projectSchemasEnHtml: generateProjectSchemasHtml(projectsEn, identity),
    projectSchemasJaHtml: generateProjectSchemasHtml(projectsJa, identity),
    certCardsHtml: generateCertificationCards(projectData.certifications, dataHash, 'ko'),
    certCardsEnHtml: generateCertificationCards(
      (projectDataEn && projectDataEn.certifications) || projectData.certifications,
      `${dataHash}:en-certs`,
      'en'
    ),
    certCardsJaHtml: generateCertificationCards(
      (projectDataJa && projectDataJa.certifications) || projectData.certifications,
      `${dataHash}:ja-certs`,
      'ja'
    ),
    skillsHtml: generateSkillsList(projectData.skills, dataHash),
    skillsEnHtml: generateSkillsList(
      (projectDataEn && projectDataEn.skills) || projectData.skills,
      `${dataHash}:en-skills`
    ),
    skillsJaHtml: generateSkillsList(
      (projectDataJa && projectDataJa.skills) || projectData.skills,
      `${dataHash}:ja-skills`
    ),
    heroContentHtml: generateHeroContent({
      ...projectData.hero,
      email: projectData.contact && projectData.contact.email,
    }),
    labDemosHtml: generateLabDemos('ko', projectData.projects),
    labDemosEnHtml: generateLabDemos('en', projectsEn),
    labDemosJaHtml: generateLabDemos('ja', projectsJa),
    skillDomainsHtml: generateSkillDomainCards(projectData.skills, 'ko', projectData),
    skillDomainsEnHtml: generateSkillDomainCards(
      (projectDataEn && projectDataEn.skills) || projectData.skills,
      'en',
      projectDataEn || {}
    ),
    skillDomainsJaHtml: generateSkillDomainCards(
      (projectDataJa && projectDataJa.skills) || projectData.skills,
      'ja',
      projectDataJa || {}
    ),
    resumeDescriptionHtml: /** @type {(resume?: typeof projectData.resume) => string} */ (
      generateResumeDescription
    )(projectData.resume),
    infrastructureCardsHtml: generateInfrastructureCards(projectData.infrastructure),
    infrastructureCardsEnHtml: generateInfrastructureCards(
      (projectDataEn && projectDataEn.infrastructure) || projectData.infrastructure
    ),
    infrastructureCardsJaHtml: generateInfrastructureCards(
      (projectDataJa && projectDataJa.infrastructure) || projectData.infrastructure
    ),
    contactGridHtml: generateContactGrid(projectData.contact, 'ko'),
    contactGridEnHtml: generateContactGrid((projectDataEn || projectData).contact, 'en'),
    contactGridJaHtml: generateContactGrid((projectDataJa || projectData).contact, 'ja'),
    aboutContentHtml: generateAboutContent(projectData.aboutSection, dataHash, 'ko'),
    aboutContentEnHtml: generateAboutContent(
      (projectDataEn && projectDataEn.aboutSection) || projectData.aboutSection,
      `${dataHash}:en-about`,
      'en'
    ),
    aboutContentJaHtml: generateAboutContent(
      (projectDataJa && projectDataJa.aboutSection) || projectData.aboutSection,
      `${dataHash}:ja-about`,
      'ja'
    ),
    profileBentoHtml: generateProfileBento(projectData, 'ko'),
    profileBentoEnHtml: generateProfileBento(projectDataEn || projectData, 'en'),
    profileBentoJaHtml: generateProfileBento(projectDataJa || projectData, 'ja'),
    printPdfUrl: projectData.resumeDownload?.pdfUrl || '',
    printPdfEnUrl: projectDataEn?.resumeDownload?.pdfUrl || '',
    printPdfJaUrl: projectDataJa?.resumeDownload?.pdfUrl || '',
    heroPortraitHtml: generateHeroPortrait(projectData, 'ko', photo),
    heroPortraitEnHtml: generateHeroPortrait(projectDataEn || projectData, 'en', photo),
    heroPortraitJaHtml: generateHeroPortrait(projectDataJa || projectData, 'ja', photo),
    heroTrustHtml: generateHeroTrust(projectData, 'ko'),
    heroTrustEnHtml: generateHeroTrust(projectDataEn || projectData, 'en'),
    heroTrustJaHtml: generateHeroTrust(projectDataJa || projectData, 'ja'),
    achievementsHtml: generateAchievementsSection(projectData),
    achievementsEnHtml: generateAchievementsSection(projectDataEn || projectData),
    achievementsJaHtml: generateAchievementsSection(projectDataJa || projectData),
    expertiseHtml: generateExpertiseSection(projectData, 'ko'),
    expertiseEnHtml: generateExpertiseSection(projectDataEn || projectData, 'en'),
    expertiseJaHtml: generateExpertiseSection(projectDataJa || projectData, 'ja'),
    coverLetterHtml: generateCoverLetterSection(
      projectData.coverLetter && projectData.coverLetter.ko
    ),
    coverLetterEnHtml: generateCoverLetterSection(
      (projectData.coverLetter && projectData.coverLetter.en) ||
        (projectDataEn && projectDataEn.coverLetter && projectDataEn.coverLetter.en)
    ),
    coverLetterJaHtml: generateCoverLetterSection(
      (projectData.coverLetter && projectData.coverLetter.ja) ||
        (projectDataJa && projectDataJa.coverLetter && projectDataJa.coverLetter.ja)
    ),
  };

  return {
    projectData,
    dataHash,
    templates,
    sharedCases,
  };
}

/**
 * Convert binary assets to base64 strings.
 * @param {{ogImageBuffer: Buffer, ogImageEnBuffer: Buffer, ogImageJaBuffer?: Buffer}} buffers - Binary assets.
 * @returns {{ogImageBase64: string, ogImageEnBase64: string, ogImageJaBase64: string}} Base64 payload.
 */
function encodeBinaryAssets({ ogImageBuffer, ogImageEnBuffer, ogImageJaBuffer }) {
  return {
    ogImageBase64: ogImageBuffer.toString('base64'),
    ogImageEnBase64: ogImageEnBuffer.toString('base64'),
    ogImageJaBase64:
      ogImageJaBuffer && ogImageJaBuffer.length > 0 ? ogImageJaBuffer.toString('base64') : '',
  };
}

module.exports = {
  processProjectData,
  encodeBinaryAssets,
};
