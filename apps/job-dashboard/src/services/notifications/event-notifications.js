import { NotificationChannel, NotificationEvent } from './constants.js';
import { sendSlackNotification, triggerAutomationWebhook } from './delivery.js';
import { determineStatus, escapeSlackMrkdwn, formatSlackLink, sanitizeData } from './formatters.js';
import { saveNotificationHistory } from './history-preferences.js';

/** @type {Record<string, string>} */
const PLATFORM_NAMES = {
  wanted: '원티드',
  jobkorea: '잡코리아',
  saramin: '사람인',
  remember: '리멤버',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  greeting: 'GreetingHR',
  coupang: 'Coupang (Greenhouse)',
  krafton: 'Krafton (Greenhouse)',
  alio: '알리오',
  gojobs: '나라일터',
  cleaneye: '클린아이',
  amazon: 'Amazon',
  line: 'LINE',
  naver: 'NAVER',
  kakao: 'Kakao',
  toss: 'Toss',
  daangn: '당근',
  woowahan: '우아한형제들',
  jumpit: '점핏',
};

const AUTO_SUBMIT_PLATFORMS = new Set([
  'wanted',
  'remember',
  'jobkorea',
  'greenhouse',
  'lever',
  'ashby',
  'greeting',
]);

/**
 * @param {string} raw
 * @returns {string}
 */
function formatRecommendationBadge(raw) {
  if (raw === 'apply') return '추천';
  if (raw === 'review') return '검토';
  if (raw === 'skip') return '비추천';
  return raw;
}

/**
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function safeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * @typedef {Record<string, unknown> & {
 *   position?: string;
 *   title?: string;
 *   company?: string;
 *   platform?: string;
 *   source?: string;
 * }} NotificationJob
 *
 * @typedef {{
 *   channels?: string[];
 *   slack?: import('./delivery.js').SlackNotificationOptions;
 *   [key: string]: unknown;
 * }} NotifyOptions
 */

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {string} eventType
 * @param {Record<string, unknown>} data
 * @param {NotifyOptions} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function notify(service, eventType, data, options = {}) {
  if (typeof service.ensurePreferencesLoaded === 'function') {
    await service.ensurePreferencesLoaded();
  }
  if (!service.isEnabled(eventType)) {
    return { sent: false, reason: 'disabled' };
  }

  const channels = options.channels || service.getChannels(eventType);
  /** @type {Record<string, { sent?: boolean; [key: string]: unknown }>} */
  const results = {};
  /** @type {import('./history-preferences.js').NotificationHistoryRecord} */
  const historyRecord = {
    id: crypto.randomUUID(),
    eventType,
    data: sanitizeData(data),
    channels,
    timestamp: new Date().toISOString(),
    status: 'pending',
  };

  if (channels.includes(NotificationChannel.SLACK) || channels.includes(NotificationChannel.BOTH)) {
    results.slack = await sendSlackNotification(service, data, options.slack);
  }

  if (
    channels.includes(NotificationChannel.WEBHOOK) ||
    channels.includes(NotificationChannel.BOTH)
  ) {
    results.webhook = await triggerAutomationWebhook(service, eventType, data);
  }

  historyRecord.status = determineStatus(results);
  historyRecord.results = results;

  saveNotificationHistory(service, historyRecord).catch((error) => {
    console.error('[NotificationService] Failed to save history:', error.message);
  });

  return {
    sent: historyRecord.status === 'success' || historyRecord.status === 'partial',
    historyId: historyRecord.id,
    results,
    status: historyRecord.status,
  };
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {NotificationJob} job
 * @param {number | string} matchScore
 * @param {string} applicationId
 * @param {NotifyOptions} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendApprovalRequest(service, job, matchScore, applicationId, options = {}) {
  const position = escapeSlackMrkdwn(job.position || job.title);
  const company = escapeSlackMrkdwn(job.company);
  const rawPlatform = String(job.platform || job.source || '').toLowerCase();
  const platformLabel = escapeSlackMrkdwn(PLATFORM_NAMES[rawPlatform] || rawPlatform || 'unknown');
  const safeUrl = safeHttpUrl(job.sourceUrl || job.url || job.applicationUrl);
  const screening =
    job.llmScreening && typeof job.llmScreening === 'object'
      ? /** @type {{ fitScore?: number; recommendation?: string; summary?: string; reasons?: string[]; concerns?: string[]; tailoredAngle?: string }} */ (
          job.llmScreening
        )
      : null;
  const submitModeText = AUTO_SUBMIT_PLATFORMS.has(rawPlatform)
    ? '자동제출 가능 (CAPTCHA·미확인 질문 발견 시 초안 핸드오프)'
    : '승인 시 Gemini 맞춤 초안 생성·수동 제출 링크 핸드오프';

  const lines = [
    '🔔 *채용 공고 지원 승인 요청*',
    '',
    `*회사:* ${company}`,
    `*포지션:* ${safeUrl ? formatSlackLink(safeUrl, String(job.position || job.title || '공고 확인')) : position}`,
    `*플랫폼:* ${platformLabel}`,
    `*키워드 점수:* ${matchScore}/100${screening?.fitScore != null ? `  |  *Gemini 심사:* ${screening.fitScore}/100 (${escapeSlackMrkdwn(formatRecommendationBadge(String(screening.recommendation || '')))})` : ''}`,
    `*지원 방식:* ${submitModeText}`,
  ];

  if (screening?.summary) {
    lines.push('', `*요약:* ${escapeSlackMrkdwn(screening.summary)}`);
  }
  if (Array.isArray(screening?.reasons) && screening.reasons.length > 0) {
    lines.push(`*강점:* ${screening.reasons.map((r) => escapeSlackMrkdwn(r)).join(' · ')}`);
  }
  if (Array.isArray(screening?.concerns) && screening.concerns.length > 0) {
    lines.push(`*주의:* ${screening.concerns.map((c) => escapeSlackMrkdwn(c)).join(' · ')}`);
  }

  const summaryText = lines.join('\n');

  const message = {
    text: `${summaryText}\n\n*Actions:* 아래 버튼으로 승인 또는 거절하세요.`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: summaryText,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: '✅ 승인 & 자동지원', emoji: true },
            style: 'primary',
            action_id: 'approve_application',
            value: String(applicationId),
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: '❌ 거절', emoji: true },
            style: 'danger',
            action_id: 'reject_application',
            value: String(applicationId),
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: '📋 상세 & 초안', emoji: true },
            action_id: 'view_application',
            value: String(applicationId),
          },
        ],
      },
    ],
  };

  return notify(
    service,
    NotificationEvent.APPROVAL_REQUIRED,
    {
      job,
      matchScore,
      applicationId,
      message,
    },
    {
      ...options,
      slack: message,
    }
  );
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {NotificationJob} job
 * @param {string} applicationId
 * @param {string} platform
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendApplicationSuccess(service, job, applicationId, platform) {
  const data = {
    job,
    applicationId,
    platform,
    timestamp: new Date().toISOString(),
  };

  const slackMessage = {
    text:
      '✅ *Application Submitted Successfully*\n\n' +
      `*Company:* ${escapeSlackMrkdwn(job.company)}\n` +
      `*Position:* ${escapeSlackMrkdwn(job.position || job.title)}\n` +
      `*Platform:* ${escapeSlackMrkdwn(platform)}\n` +
      `*Application ID:* \`${applicationId}\``,
  };

  return notify(service, NotificationEvent.APPLICATION_SUCCESS, data, {
    slack: slackMessage,
  });
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {NotificationJob} job
 * @param {string} applicationId
 * @param {unknown} error
 * @param {string} platform
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendApplicationFailed(service, job, applicationId, error, platform) {
  const data = {
    job,
    applicationId,
    error: /** @type {{ message?: string }} */ (error)?.message || String(error),
    platform,
    timestamp: new Date().toISOString(),
  };

  const slackMessage = {
    text:
      '❌ *Application Failed*\n\n' +
      `*Company:* ${escapeSlackMrkdwn(job.company)}\n` +
      `*Position:* ${escapeSlackMrkdwn(job.position || job.title)}\n` +
      `*Platform:* ${escapeSlackMrkdwn(platform)}\n` +
      `*Error:* \`\`\`${escapeSlackMrkdwn(data.error)}\`\`\``,
  };

  return notify(service, NotificationEvent.APPLICATION_FAILED, data, {
    slack: slackMessage,
  });
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {Record<string, unknown> & { applied?: number; pending?: number; failed?: number; successRate?: number }} stats
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendDailySummary(service, stats) {
  const data = {
    ...stats,
    date: new Date().toISOString().split('T')[0],
    timestamp: new Date().toISOString(),
  };

  const slackMessage = {
    text:
      '📊 *Daily Application Summary*\n\n' +
      `*Date:* ${data.date}\n` +
      `*Total Applied:* ${stats.applied || 0}\n` +
      `*Pending Approval:* ${stats.pending || 0}\n` +
      `*Failed:* ${stats.failed || 0}\n` +
      `*Success Rate:* ${stats.successRate || 0}%`,
  };

  return notify(service, NotificationEvent.DAILY_SUMMARY, data, {
    slack: slackMessage,
    channels: [NotificationChannel.SLACK],
  });
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {NotificationJob} job
 * @param {string} platform
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendCaptchaDetected(service, job, platform) {
  const data = {
    job,
    platform,
    timestamp: new Date().toISOString(),
  };

  const slackMessage = {
    text:
      '🤖 *CAPTCHA Detected - Manual Intervention Required*\n\n' +
      `*Company:* ${escapeSlackMrkdwn(job.company)}\n` +
      `*Position:* ${escapeSlackMrkdwn(job.position || job.title)}\n` +
      `*Platform:* ${escapeSlackMrkdwn(platform)}\n\n` +
      'Please check the platform manually to continue.',
  };

  return notify(service, NotificationEvent.CAPTCHA_DETECTED, data, {
    slack: slackMessage,
  });
}

/**
 * @param {import('../notifications.js').NotificationService} service
 * @param {string} platform
 * @param {string} resumeId
 * @param {boolean} [success]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function sendResumeSync(service, platform, resumeId, success = true) {
  const data = {
    platform,
    platformName: PLATFORM_NAMES[platform] || platform,
    resumeId,
    success,
    timestamp: new Date().toISOString(),
  };

  const icon = success ? '✅' : '❌';
  const status = success ? 'completed' : 'failed';

  const slackMessage = {
    text:
      `${icon} *Resume Sync ${status.toUpperCase()}*\n\n` +
      `*Platform:* ${escapeSlackMrkdwn(PLATFORM_NAMES[platform] || platform)}\n` +
      `*Resume ID:* \`${escapeSlackMrkdwn(resumeId)}\``,
  };

  return notify(service, NotificationEvent.RESUME_SYNC, data, {
    slack: slackMessage,
  });
}
