/**
 * @file Unit tests for build-orchestrator.js
 * @description Tests for runWorkerBuild orchestration function
 */

// Mock all dependencies using the CORRECT module paths
jest.mock('../../../../apps/portfolio/lib/file-reader', () => ({
  readBuildInputs: jest.fn(),
}));
jest.mock('../../../../apps/portfolio/lib/data-processor', () => ({
  processProjectData: jest.fn(),
  encodeBinaryAssets: jest.fn(),
}));
jest.mock('../../../../apps/portfolio/lib/html-transformer', () => ({
  buildJapaneseTemplate: jest.fn((html) => html.replace('lang="ko"', 'lang="ja"')),
  buildLocalizedHtml: jest.fn(),
  escapeForTemplateLiteral: jest.fn(),
}));
jest.mock('../../../../apps/portfolio/lib/csp-hash-generator', () => ({
  extractStyleHashes: jest.fn(),
  mergeHashes: jest.fn(),
}));
jest.mock('../../../../apps/portfolio/lib/security-headers', () => ({
  generateSecurityHeaders: jest.fn(),
  generateStaticSecurityHeaders: jest.fn(),
  CSP_NONCE_PLACEHOLDER: '__CSP_NONCE__',
}));
jest.mock('../../../../apps/portfolio/lib/templates', () => ({
  injectScriptNoncePlaceholder: jest.fn((html) => html),
}));
jest.mock('../../../../apps/portfolio/lib/content-lastmod', () => ({
  resolveContentLastmod: jest.fn(() => '2026-09-20'),
}));
jest.mock('../../../../apps/portfolio/lib/worker-writer', () => ({
  buildAndWriteWorker: jest.fn(),
}));
jest.mock('../../../../apps/portfolio/lib/build-static-assets', () => ({
  copySocialImages: jest.fn(),
}));

const { readBuildInputs } = require('../../../../apps/portfolio/lib/file-reader');
const {
  processProjectData,
  encodeBinaryAssets,
} = require('../../../../apps/portfolio/lib/data-processor');
const {
  buildLocalizedHtml,
  escapeForTemplateLiteral,
} = require('../../../../apps/portfolio/lib/html-transformer');
const {
  extractStyleHashes,
  mergeHashes,
} = require('../../../../apps/portfolio/lib/csp-hash-generator');
const {
  generateSecurityHeaders,
  generateStaticSecurityHeaders,
} = require('../../../../apps/portfolio/lib/security-headers');
const { injectScriptNoncePlaceholder } = require('../../../../apps/portfolio/lib/templates');
const { buildAndWriteWorker } = require('../../../../apps/portfolio/lib/worker-writer');
const { copySocialImages } = require('../../../../apps/portfolio/lib/build-static-assets');
const { runWorkerBuild } = require('../../../../apps/portfolio/lib/build-orchestrator');

describe('build-orchestrator', () => {
  const mockLogger = { log: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const buildOpts = {
    baseDir: '/base',
    version: '1.0.0',
    allowedEmails: ['test@test.com'],
    logger: mockLogger,
  };

  beforeEach(() => {
    jest.clearAllMocks();

    readBuildInputs.mockResolvedValue({
      sitemapXml: '<urlset><url><lastmod>2020-01-01</lastmod></url></urlset>',
      indexHtmlRaw: '<html></html>',
      indexEnHtmlRaw: '<html lang="en"></html>',
      projectDataRaw: '{\n  "resume": [],\n  "projects": []\n}',
      projectDataEnRaw: '{"resume":[],"projects":[],"locale":"en"}',
      projectDataJaRaw: '{"resume":[],"projects":[]}',
      mainJs: 'main()',
      cssContent: 'body{}',
      manifestJson: '{}',
      manifestEnJson: '{}',
      serviceWorker: 'self.addEventListener("fetch",()=>{})',
      ogImageBuffer: Buffer.from('image'),
      ogImageEnBuffer: Buffer.from('image-en'),
      resumePdfBuffer: Buffer.from('pdf'),
    });

    processProjectData.mockReturnValue({
      sharedCases: [],
      projectData: {
        resume: [{ title: 'Test' }],
        projects: [{ title: 'Proj' }],
        resumeDownload: { pdfUrl: '/a.pdf', docxUrl: '/a.docx', mdUrl: '/a.md' },
      },
      templates: {
        heroContentHtml: '<h1>Hero</h1>',
        resumeDescriptionHtml: '',
        resumeCardsHtml: '<div>cards</div>',
        resumeCardsEnHtml: '<div>cards-en</div>',
        resumeCardsJaHtml: '<div>cards-ja</div>',
        projectCardsHtml: '<div>projects</div>',
        projectCardsEnHtml: '<div>projects-en</div>',
        projectCardsJaHtml: '<div>projects-ja</div>',
        projectSchemasHtml:
          '<script>{"creator":{"@type":"Person","name":"예시 이름","alternateName":"Example Person"}}</script>',
        projectSchemasEnHtml:
          '<script>{"creator":{"@type":"Person","name":"예시 이름","alternateName":"Example Person"}}</script>',
        projectSchemasJaHtml:
          '<script>{"creator":{"@type":"Person","name":"예시 이름","alternateName":"Example Person"},"isPartOf":{"@type":"WebSite","name":"Example Person Resume"}}</script>',
        infrastructureCardsHtml: '<div>infra</div>',
        certCardsHtml: '<div>certs</div>',
        skillsHtml: '<div>skills</div>',
        contactGridHtml: '<div>contact</div>',
      },
    });

    encodeBinaryAssets.mockReturnValue({
      ogImageBase64: 'base64img',
      ogImageEnBase64: 'base64img-en',
      resumePdfBase64: 'base64pdf',
    });

    buildLocalizedHtml.mockReturnValue('<html>built</html>');
    extractStyleHashes.mockReturnValue(["'sha256-style'"]);
    mergeHashes.mockReturnValue(["'sha256-style'"]);
    injectScriptNoncePlaceholder.mockImplementation((html) => html);
    escapeForTemplateLiteral.mockImplementation((value) => `escaped:${value}`);
    generateSecurityHeaders.mockReturnValue('const SECURITY_HEADERS = {};');
    generateStaticSecurityHeaders.mockReturnValue({ 'X-Content-Type-Options': 'nosniff' });
    buildAndWriteWorker.mockReturnValue({ workerSizeKB: '100.00' });
  });

  describe('runWorkerBuild', () => {
    it('calls readBuildInputs with baseDir and logger', async () => {
      await runWorkerBuild(buildOpts);
      expect(readBuildInputs).toHaveBeenCalledWith(
        expect.objectContaining({ baseDir: '/base', logger: mockLogger })
      );
    });

    it('calls processProjectData with raw data', async () => {
      await runWorkerBuild(buildOpts);
      expect(processProjectData).toHaveBeenCalled();
    });

    it('calls encodeBinaryAssets', async () => {
      await runWorkerBuild(buildOpts);
      expect(encodeBinaryAssets).toHaveBeenCalled();
    });

    it('calls buildLocalizedHtml for all locales (ko, en, ja)', async () => {
      await runWorkerBuild(buildOpts);
      expect(buildLocalizedHtml).toHaveBeenCalledTimes(3);
    });

    it('calls injectScriptNoncePlaceholder for all locales', async () => {
      await runWorkerBuild(buildOpts);
      expect(injectScriptNoncePlaceholder).toHaveBeenCalledTimes(3);
    });

    it('calls extractStyleHashes for all locales', async () => {
      await runWorkerBuild(buildOpts);
      expect(extractStyleHashes).toHaveBeenCalledTimes(3);
    });

    it('calls mergeHashes', async () => {
      await runWorkerBuild(buildOpts);
      expect(mergeHashes).toHaveBeenCalled();
    });

    it('calls escapeForTemplateLiteral for all locale HTML and data payloads', async () => {
      await runWorkerBuild(buildOpts);
      expect(escapeForTemplateLiteral).toHaveBeenCalledTimes(6);
    });

    it('calls generateSecurityHeaders and generateStaticSecurityHeaders', async () => {
      await runWorkerBuild(buildOpts);
      expect(generateSecurityHeaders).toHaveBeenCalled();
      expect(generateStaticSecurityHeaders).toHaveBeenCalledWith();
      expect(generateStaticSecurityHeaders).toHaveBeenCalledWith({ corp: 'cross-origin' });
    });

    it('hashes standaloneCssContent when provided', async () => {
      readBuildInputs.mockResolvedValueOnce({
        sitemapXml: '<urlset><url><lastmod>2020-01-01</lastmod></url></urlset>',
        indexHtmlRaw: '<html></html>',
        indexEnHtmlRaw: '<html lang="en"></html>',
        projectDataRaw: '{"resume":[],"projects":[]}',
        projectDataEnRaw: '{"resume":[],"projects":[],"locale":"en"}',
        projectDataJaRaw: '{"resume":[],"projects":[]}',
        mainJs: 'main()',
        cssContent: 'body{}',
        standaloneCssContent: '.not-found{display:grid}',
        manifestJson: '{}',
        manifestEnJson: '{}',
        serviceWorker: 'self.addEventListener("fetch",()=>{})',
        ogImageBuffer: Buffer.from('image'),
        ogImageEnBuffer: Buffer.from('image-en'),
        resumePdfBuffer: Buffer.from('pdf'),
      });

      await runWorkerBuild(buildOpts);
      expect(extractStyleHashes).toHaveBeenCalledWith('<style>.not-found{display:grid}</style>');
      expect(buildAndWriteWorker.mock.calls[0][0].standaloneStyle).toBe(
        'escaped:<style>.not-found{display:grid}</style>'
      );
    });

    it('strips internal-only keys from embedded public resume data payloads', async () => {
      readBuildInputs.mockResolvedValueOnce({
        sitemapXml: '<urlset><url><lastmod>2020-01-01</lastmod></url></urlset>',
        indexHtmlRaw: '<html></html>',
        indexEnHtmlRaw: '<html lang="en"></html>',
        projectDataRaw: JSON.stringify({
          resume: [],
          projects: [],
          platformVariants: { wanted: { headline: 'internal' } },
          resumeEn: [{ title: 'dup' }],
          projectsEn: [{ title: 'dup' }],
          achievements: ['internal'],
          coreCompetencies: ['internal'],
        }),
        projectDataEnRaw: '{"resume":[],"projects":[],"locale":"en","platformVariants":{}}',
        projectDataJaRaw: '{"resume":[],"projects":[],"achievements":[]}',
        mainJs: 'main()',
        cssContent: 'body{}',
        manifestJson: '{}',
        manifestEnJson: '{}',
        serviceWorker: 'self.addEventListener("fetch",()=>{})',
        ogImageBuffer: Buffer.from('image'),
        ogImageEnBuffer: Buffer.from('image-en'),
        resumePdfBuffer: Buffer.from('pdf'),
      });

      await runWorkerBuild(buildOpts);
      const writerCall = buildAndWriteWorker.mock.calls[0][0];
      expect(writerCall.resumeDataJson).toBe('escaped:{"resume":[],"projects":[]}');
      expect(writerCall.resumeDataEnJson).toBe('escaped:{"resume":[],"projects":[],"locale":"en"}');
      expect(writerCall.resumeDataJaJson).toBe('escaped:{"resume":[],"projects":[]}');
    });

    it('copies social images using the base dir', async () => {
      await runWorkerBuild(buildOpts);
      expect(copySocialImages).toHaveBeenCalledWith('/base');
    });

    it('calls buildAndWriteWorker', async () => {
      await runWorkerBuild(buildOpts);
      expect(buildAndWriteWorker).toHaveBeenCalled();
    });

    it('logs build stats', async () => {
      await runWorkerBuild(buildOpts);
      expect(mockLogger.log).toHaveBeenCalled();
    });

    it('stamps the content lastmod into the worker and the sitemap', async () => {
      await runWorkerBuild(buildOpts);
      const writerCall = buildAndWriteWorker.mock.calls[0][0];
      expect(writerCall.contentLastmod).toBe('2026-09-20');
      expect(writerCall.sitemapXml).toBe(
        '<urlset><url><lastmod>2026-09-20</lastmod></url></urlset>'
      );
    });

    it('passes version to buildAndWriteWorker', async () => {
      await runWorkerBuild(buildOpts);
      const writerCall = buildAndWriteWorker.mock.calls[0][0];
      expect(writerCall.version).toBe('1.0.0');
    });

    it('passes allowedEmails to buildAndWriteWorker', async () => {
      await runWorkerBuild(buildOpts);
      const writerCall = buildAndWriteWorker.mock.calls[0][0];
      expect(writerCall.allowedEmails).toEqual(['test@test.com']);
    });

    it('passes escaped locale resume data to buildAndWriteWorker', async () => {
      await runWorkerBuild(buildOpts);
      const writerCall = buildAndWriteWorker.mock.calls[0][0];
      expect(writerCall.resumeDataJson).toBe('escaped:{"resume":[],"projects":[]}');
      expect(writerCall.resumeDataEnJson).toBe('escaped:{"resume":[],"projects":[],"locale":"en"}');
      expect(writerCall.resumeDataJaJson).toBe('escaped:{"resume":[],"projects":[]}');
    });

    it('exits if worker size exceeds 1300KB sanity threshold', async () => {
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {});
      buildAndWriteWorker.mockReturnValue({ workerSizeKB: '1350.00' });

      await runWorkerBuild(buildOpts);
      expect(mockExit).toHaveBeenCalledWith(1);
      mockExit.mockRestore();
    });

    it('does not exit if worker size is under 1300KB', async () => {
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {});
      buildAndWriteWorker.mockReturnValue({ workerSizeKB: '1000.00' });

      await runWorkerBuild(buildOpts);
      expect(mockExit).not.toHaveBeenCalled();
      mockExit.mockRestore();
    });

    it('logs template cache as Empty when dataHash is null', async () => {
      const { TEMPLATE_CACHE } = require('../../../../apps/portfolio/lib/config');
      TEMPLATE_CACHE.dataHash = null;

      await runWorkerBuild(buildOpts);
      expect(mockLogger.log).toHaveBeenCalledWith(expect.stringContaining('Template cache: Empty'));
    });

    it('logs template cache as Active when dataHash is set', async () => {
      const { TEMPLATE_CACHE } = require('../../../../apps/portfolio/lib/config');
      TEMPLATE_CACHE.dataHash = 'abc123';

      await runWorkerBuild(buildOpts);
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.stringContaining('Template cache: Active')
      );
      TEMPLATE_CACHE.dataHash = null;
    });
  });
});
