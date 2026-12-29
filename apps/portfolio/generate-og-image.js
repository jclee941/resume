const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const { defaultOwnerIdentity } = require('./lib/owner-identity');

/**
 * Generate Open Graph images for resume site
 * Supports Korean, English, and Japanese variants
 * Size: 1200x630px (recommended for og:image)
 * Design: Minimal with brand colors and language-specific text
 * @param {'ko' | 'en' | 'ja'} [language='ko']
 */
async function generateOGImage(language = 'ko') {
  const width = 1200;
  const height = 630;

  const identity = defaultOwnerIdentity();
  const content = {
    ko: {
      name: identity.nameKo,
      subtitleLines: ['Security Engineer', 'Infra · SIEM · Automation'],
      stats: '금융 보안 인프라 · SIEM · IaC · Python/Go',
      url: 'resume.jclee.me',
      label: '한국어',
    },
    en: {
      name: identity.nameEn,
      subtitleLines: ['Security Engineer', 'Infra · SIEM · Automation'],
      stats: 'Financial Security · SIEM · IaC · Python/Go',
      url: 'resume.jclee.me',
      label: 'English',
    },
    ja: {
      name: identity.nameJa,
      subtitleLines: ['Security Engineer', 'Infra · SIEM · Automation'],
      stats: '金融セキュリティ · SIEM · IaC · Python/Go',
      url: 'resume.jclee.me',
      label: '日本語',
    },
  };

  const data = content[language] || content.ko;
  const sansFont =
    language === 'ja'
      ? "Inter, 'Noto Sans CJK JP', sans-serif"
      : language === 'ko'
        ? "Inter, 'Noto Sans CJK KR', sans-serif"
        : 'Inter, sans-serif';

  // Palette follows apps/portfolio/DESIGN.md: dark charcoal canvas, single cyan accent, no secondary hue.
  let svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`;
  svg += '<defs>';
  svg += '<linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">';
  svg += '<stop offset="0%" stop-color="#15181e" />';
  svg += '<stop offset="55%" stop-color="#0f1115" />';
  svg += '<stop offset="100%" stop-color="#0f1115" />';
  svg += '</linearGradient>';
  svg += '<pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">';
  svg +=
    '<path d="M 32 0 L 0 0 0 32" fill="none" stroke="#5aa9b8" stroke-opacity="0.06" stroke-width="1"/>';
  svg += '</pattern>';
  svg += '</defs>';
  svg += `<rect width="${width}" height="${height}" fill="url(#bg)"/>`;
  svg += `<rect width="${width}" height="${height}" fill="url(#grid)"/>`;
  svg += `<rect x="44" y="44" width="${width - 88}" height="${height - 88}" rx="16" fill="#171a21" fill-opacity="0.72" stroke="#262a33" stroke-width="1.5"/>`;
  svg += '<rect x="96" y="108" width="76" height="6" rx="3" fill="#5aa9b8"/>';

  // Language badge (top-right inside card frame)
  const badgeX = width - 172;
  const badgeY = 123;
  svg += `<rect x="${width - 248}" y="92" width="152" height="46" rx="23" fill="#5aa9b8" fill-opacity="0.14" stroke="#6b7282" stroke-width="1.5"/>`;
  svg += `<text x="${badgeX}" y="${badgeY}" font-family="${sansFont}" font-size="20" font-weight="600" fill="#9bd8e1" text-anchor="middle">${escapeXml(data.label)}</text>`;

  // Left-aligned operational-glass typography matching the hero layout
  svg += '<g transform="translate(96, 224)">';
  svg += `<text x="0" y="0" font-family="${sansFont}" font-size="76" font-weight="700" fill="#e7e9ee" letter-spacing="-0.03em">${escapeXml(data.name)}</text>`;

  const subtitleLines = data.subtitleLines || ['Security Engineer', 'Infra · SIEM · Automation'];
  subtitleLines.forEach((line, index) => {
    const y = index === 0 ? 74 : 126;
    const fill = index === 0 ? '#9bd8e1' : '#86c7d2';
    const size = index === 0 ? 40 : 34;
    svg += `<text x="0" y="${y}" font-family="${sansFont}" font-size="${size}" font-weight="600" fill="${fill}">${escapeXml(line)}</text>`;
  });

  svg += `<text x="0" y="206" font-family="${sansFont}" font-size="28" font-weight="500" fill="#aab1bd">${escapeXml(data.stats)}</text>`;
  svg += `<text x="0" y="294" font-family="IBM Plex Mono, monospace" font-size="24" font-weight="500" fill="#8b94a3">${escapeXml(data.url)}</text>`;
  svg += '</g></svg>';

  /** @type {Array<{ ext: string, format: 'png' | 'webp' }>} */
  const formats = [
    { ext: 'png', format: 'png' },
    { ext: 'webp', format: 'webp' },
  ];

  const results = [];

  for (const fmt of formats) {
    const fileName =
      language === 'ko'
        ? `og-image.${fmt.ext}`
        : language === 'ja'
          ? `og-image-ja.${fmt.ext}`
          : `og-image-en.${fmt.ext}`;
    const outputPath = path.join(__dirname, fileName);

    try {
      await sharp(Buffer.from(svg))[fmt.format]().toFile(outputPath);

      const stats = fs.statSync(outputPath);
      results.push({
        file: fileName,
        size: stats.size,
        language,
      });

      logger.log(`✅ Generated: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`❌ Error generating ${fileName}:`, msg);
      throw error;
    }
  }

  return results;
}

/**
 * @param {string} str
 * @returns {string}
 */
function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

if (require.main === module) {
  (async () => {
    try {
      logger.log('📸 Generating Open Graph images...');
      logger.log('');

      logger.log('🇰🇷 Korean version:');
      await generateOGImage('ko');
      logger.log('');

      logger.log('🇺🇸 English version:');
      await generateOGImage('en');
      logger.log('');

      logger.log('🇯🇵 Japanese version:');
      await generateOGImage('ja');
      logger.log('');

      logger.log('✅ All Open Graph images generated successfully!');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error('❌ Generation failed:', msg);
      process.exit(1);
    }
  })();
}

module.exports = { generateOGImage };
