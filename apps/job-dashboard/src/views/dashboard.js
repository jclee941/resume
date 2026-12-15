import { DASHBOARD_STYLES } from './styles.js';
import { DASHBOARD_SCRIPTS } from './scripts.js';

import { STATUS_LABELS } from './scripts/state.js';

const statusOptions = Object.entries(STATUS_LABELS)
  .map(([value, label]) => `<option value="${value}">${label}</option>`)
  .join('');

const DASHBOARD_HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>Job Dashboard - CF Native</title>
  <style>{{STYLES}}</style>
</head>
<body>
  <header role="banner">
  <h1>
    Job Dashboard
  </h1>
  </header>
  
  <section class="card" aria-labelledby="automation-heading">
    <div class="section-header">
      <h2 id="automation-heading">자동화</h2>
      <div class="toolbar" role="toolbar" aria-label="자동화 도구">
        <button class="btn btn-primary" data-action="collect-public-jobs" id="collectBtn">🌐 전체 공고 수집</button>
        <button class="btn btn-primary" data-action="job-search" id="searchBtn" aria-describedby="automation-desc">🔍 원티드 검색</button>
        <button class="btn btn-secondary" data-action="auto-apply" data-dry-run="true" id="dryRunBtn">🧪 자동지원 테스트</button>
        <button class="btn btn-danger" data-action="auto-apply" data-dry-run="false" id="applyBtn" disabled>자동지원 상태 확인 중…</button>
        <button class="btn btn-secondary" data-action="daily-report">📊 일일 리포트 생성</button>
      </div>
    </div>
    <div id="automationStatus" class="automation-status" role="status" aria-live="polite">
      <div id="automationMessage"></div>
    </div>
    <span id="automation-desc" class="sr-only">원티드에서 채용공고를 검색하고 새 공고를 지원 현황에 저장합니다.</span>
  </section>

  <section class="card" aria-labelledby="resume-sync-heading">
    <div class="section-header">
      <h2 id="resume-sync-heading">이력서 동기화</h2>
      <div class="toolbar" role="toolbar" aria-label="이력서 동기화 도구">
        <button class="btn btn-secondary" data-action="resume-refresh">새로고침</button>
        <button class="btn btn-primary" data-action="resume-save" id="saveResumeBtn">원본 이력서 저장</button>
        <button class="btn btn-secondary" data-action="profile-sync" data-dry-run="true" id="resumeDryRunBtn">🧪 원티드 동기화 점검</button>
        <button class="btn btn-danger" data-action="profile-sync" data-dry-run="false" id="resumeSyncBtn">⬆️ 원티드에 반영</button>
      </div>
    </div>

    <div class="form-group">
      <label for="masterResumeId">원본 이력서 키</label>
      <input type="text" id="masterResumeId" value="master" autocomplete="off">
    </div>

    <div class="form-group">
      <label for="targetResumeId">원티드 이력서 ID</label>
      <input type="text" id="targetResumeId" autocomplete="off">
    </div>

    <div class="form-group">
      <p class="form-label" id="resumeSessionStateLabel">원티드 저장 세션</p>
      <div id="resumeSessionState" class="stats" aria-labelledby="resumeSessionStateLabel"></div>
    </div>

    <div class="form-group">
      <label for="resumeUploadFile">이력서 JSON 파일 불러오기</label>
      <input type="file" id="resumeUploadFile" accept=".json,application/json">
    </div>

    <div class="form-group">
      <label for="resumePayload">원본 이력서 JSON</label>
      <textarea id="resumePayload" aria-describedby="masterResumeLoadState" rows="12" placeholder="resume_data.json 내용을 붙여넣거나 파일을 선택하세요"></textarea>
      <div id="masterResumeLoadState" role="status"></div>
    </div>

    <div id="resumeSyncStatus" class="automation-status" role="status" aria-live="polite">
      <div id="resumeSyncMessage"></div>
    </div>

    <div class="form-group">
      <p class="form-label" id="resumeSyncHistoryLabel">최근 동기화 이력</p>
      <div id="resumeSyncHistory" class="stats" aria-labelledby="resumeSyncHistoryLabel"></div>
    </div>
  </section>

  <section class="card" aria-labelledby="stats-heading">
    <h2 id="stats-heading">통계</h2>
    <div id="stats" class="stats" role="region" aria-label="지원 현황 통계">
      <div class="loading" aria-busy="true">통계를 불러오는 중…</div>
    </div>
  </section>
  
  <section class="card" aria-labelledby="discovered-heading">
    <div class="section-header">
      <h2 id="discovered-heading">발견된 채용공고</h2>
      <div class="toolbar" role="toolbar" aria-label="발견 공고 필터">
        <input type="text" class="search-box" id="discoveredSearchBox" placeholder="회사, 직무, 기술 검색..." aria-label="발견 공고 검색">
        <select id="discoveredSourceFilter" aria-label="수집 소스 필터">
          <option value="">전체 소스</option>
          <option value="toss">토스 계열</option>
          <option value="coupang">쿠팡</option>
          <option value="krafton">크래프톤</option>
          <option value="woowahan">우아한형제들</option>
          <option value="greeting">무신사/컬리/올리브영/카카오모빌리티·페이</option>
          <option value="jumpit">점핏</option>
          <option value="jobkorea">잡코리아 (홈페이지포함)</option>
          <option value="wanted">원티드</option>
          <option value="remember">리멤버</option>
          <option value="linkedin">링크드인</option>
          <option value="naver">네이버</option>
          <option value="kakao">카카오</option>
          <option value="line">라인</option>
          <option value="daangn">당근</option>
          <option value="amazon">아마존/AWS</option>
          <option value="alio">잡알리오</option>
          <option value="gojobs">나라일터</option>
          <option value="cleaneye">클린아이</option>
        </select>
        <button class="btn btn-secondary" data-action="refresh-discovered">새로고침</button>
      </div>
    </div>
    <div id="discoveredSummary" class="stats" role="region" aria-label="소스별 발견 현황"></div>
    <table role="grid" aria-describedby="discovered-heading">
      <thead>
        <tr>
          <th scope="col">점수</th>
          <th scope="col">회사</th>
          <th scope="col">포지션</th>
          <th scope="col">소스</th>
          <th scope="col" class="hide-mobile">지역/마감</th>
          <th scope="col">액션</th>
        </tr>
      </thead>
      <tbody id="discoveredJobs" aria-live="polite"></tbody>
    </table>
  </section>

  <section class="card" aria-labelledby="applications-heading">
    <div class="section-header">
      <h2 id="applications-heading">지원 현황</h2>
      <div class="toolbar" role="toolbar" aria-label="검색 및 필터">
        <input type="text" class="search-box" id="searchBox" placeholder="최근 100건에서 회사명·포지션 검색" aria-label="최근 100건에서 지원 내역 검색">
        <select id="statusFilter" aria-label="상태 필터">
          <option value="">전체 상태</option>
          ${statusOptions}
        </select>
        <button class="btn btn-primary" data-action="open-add" aria-keyshortcuts="Control+n">+ 추가</button>
        <span class="keyboard-hint hide-mobile" aria-hidden="true"><kbd>Ctrl</kbd>+<kbd>N</kbd></span>
      </div>
    </div>
    <table role="grid" aria-describedby="applications-heading">
      <thead>
        <tr>
          <th scope="col">회사</th>
          <th scope="col">포지션</th>
          <th scope="col">플랫폼</th>
          <th scope="col">상태</th>
          <th scope="col" class="hide-mobile">날짜</th>
          <th scope="col">액션</th>
        </tr>
      </thead>
      <tbody id="applications" aria-live="polite"></tbody>
    </table>
    <nav id="pagination" class="pagination" aria-label="페이지 탐색"></nav>
  </section>

  <!-- Add/Edit Modal -->
  <div class="modal" id="appModal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-content">
      <div class="modal-header">
        <h3 id="modalTitle">지원 기록 추가</h3>
        <button class="close-btn" data-action="close-modal" aria-label="모달 닫기">&times;</button>
      </div>
      <form id="appForm">
        <input type="hidden" id="appId">
        <div class="form-group">
          <label for="company">회사명 *</label>
          <input type="text" id="company" required autocomplete="organization">
        </div>
        <div class="form-group">
          <label for="position">포지션 *</label>
          <input type="text" id="position" required autocomplete="off">
        </div>
        <div class="form-group">
          <label for="platform">플랫폼</label>
          <select id="platform">
            <option value="wanted">Wanted</option>
            <option value="jobkorea">JobKorea</option>
            <option value="saramin">Saramin</option>
            <option value="linkedin">LinkedIn</option>
            <option value="remember">Remember</option>
            <option value="toss">Toss</option>
            <option value="coupang">Coupang</option>
            <option value="krafton">Krafton</option>
            <option value="woowahan">Woowahan</option>
            <option value="greeting">GreetingHR</option>
            <option value="jumpit">Jumpit</option>
            <option value="naver">Naver</option>
            <option value="kakao">Kakao</option>
            <option value="line">LINE</option>
            <option value="daangn">Daangn</option>
            <option value="amazon">Amazon/AWS</option>
            <option value="alio">잡알리오</option>
            <option value="gojobs">나라일터</option>
            <option value="cleaneye">클린아이</option>
            <option value="direct">직접지원</option>
            <option value="other">기타</option>
          </select>
        </div>
        <div class="form-group">
          <label for="status">상태</label>
          <select id="status">
            ${statusOptions}
          </select>
        </div>
        <div class="form-group">
          <label for="jobUrl">채용공고 URL</label>
          <input type="url" id="jobUrl" placeholder="https://...">
        </div>
        <div class="form-group">
          <label for="notes">메모</label>
          <textarea id="notes" placeholder="면접 일정, 연봉 정보 등..."></textarea>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" data-action="close-modal">취소</button>
          <button type="submit" class="btn btn-primary">저장</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Delete Confirm Modal -->
  <div class="modal" id="deleteModal">
    <div class="modal-content modal-content-narrow">
      <div class="modal-header">
        <h3>삭제 확인</h3>
        <button class="close-btn" data-action="close-delete" aria-label="모달 닫기">&times;</button>
      </div>
      <p class="modal-message">정말 이 지원 기록을 삭제하시겠습니까?</p>
      <div class="form-actions">
        <button class="btn btn-secondary" data-action="close-delete">취소</button>
        <button class="btn btn-danger" id="confirmDeleteBtn">삭제</button>
      </div>
    </div>
  </div>

  <!-- Admin Auth Modal -->
  <div class="modal" id="authModal" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
    <div class="modal-content modal-content-narrow">
      <div class="modal-header">
        <h3 id="authModalTitle">관리자 인증</h3>
        <button type="button" class="close-btn" data-action="close-auth" aria-label="모달 닫기">&times;</button>
      </div>
      <form id="authForm">
        <div class="form-group">
          <label for="adminTokenInput">관리자 토큰</label>
          <input type="password" id="adminTokenInput" autocomplete="current-password" placeholder="관리자 토큰을 입력하세요" required>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" data-action="close-auth">취소</button>
          <button type="submit" class="btn btn-primary">로그인</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Toast -->
  <div class="toast" id="toast"></div>

  <script>{{SCRIPTS}}</script>
</body>
</html>`;

/**
 * Security headers for all HTML responses
 * @param {string} nonce - CSP nonce for inline scripts
 * @param {string} styleHash - SHA-256 hash of inline styles
 * @returns {Record<string, string>}
 */
function getSecurityHeaders(nonce, styleHash) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'self'; script-src 'self' 'nonce-${nonce}' https://accounts.google.com; style-src 'self' '${styleHash}'; font-src 'self'; img-src 'self' data: https:; connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self';`,
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-XSS-Protection': '0',
    'Referrer-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow',
    'Permissions-Policy':
      'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
    'Cache-Control': 'public, max-age=300, must-revalidate',
  };
}

/**
 * Compute SHA-256 hash of content for CSP
 * @param {string} content
 * @returns {Promise<string>}
 */
async function computeStyleHash(content) {
  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(hashBuffer)))}`;
}

/**
 * Serve the dashboard HTML with proper security headers
 * @param {string} pathname
 * @returns {Promise<Response>}
 */
export async function serveStatic(pathname) {
  const path = pathname === '/' || pathname === '/dashboard' ? '/index.html' : pathname;

  if (path === '/index.html') {
    const nonce = crypto.randomUUID().replace(/-/g, '');
    const styleHash = await computeStyleHash(DASHBOARD_STYLES);

    const html = DASHBOARD_HTML_TEMPLATE.replace('{{STYLES}}', DASHBOARD_STYLES)
      .replace('{{SCRIPTS}}', DASHBOARD_SCRIPTS)
      .replace('<script>', `<script nonce="${nonce}">`);

    return new Response(html, {
      headers: getSecurityHeaders(nonce, styleHash),
    });
  }

  return new Response(JSON.stringify({ error: 'Not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });
}
