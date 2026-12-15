export const DASHBOARD_SCRIPT_CORE = `
function getCookieValue(name) {
  const prefix = name + '=';
  const cookie = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(prefix));
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : '';
}

// Served under /job/ by the merged portfolio Worker; API paths need the same
// prefix or they reach the portfolio router instead of this dashboard.
const API_BASE = location.pathname.startsWith('/job') ? '/job' : '';

async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  let body = options.body;

  if (body && typeof body === 'object' && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(body);
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrfToken = getCookieValue('csrf_token');
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  }

  return fetch(API_BASE + url, {
    ...options,
    method,
    headers,
    body,
    credentials: options.credentials || 'include'
  });
}

function showLoading(message = '로딩 중...') {
  isLoading = true;
  const existing = document.getElementById('loadingOverlay');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'loadingOverlay';
  overlay.className = 'loading-overlay';
  overlay.innerHTML = '<div class="loading-spinner"></div><div class="loading-text">' + escapeHtml(message) + '</div>';
  document.body.appendChild(overlay);
}

function hideLoading() {
  isLoading = false;
  const overlay = document.getElementById('loadingOverlay');
  if (overlay) overlay.remove();
}

function showError(message, retryFn = null) {
  lastError = message;
  const existing = document.getElementById('errorBanner');
  if (existing) existing.remove();
  const banner = document.createElement('div');
  banner.id = 'errorBanner';
  banner.className = 'error-banner';
  banner.innerHTML = '<span>⚠️ ' + escapeHtml(message) + '</span>';
  if (retryFn) {
    const btn = document.createElement('button');
    btn.textContent = '다시 시도';
    btn.onclick = () => { banner.remove(); retryFn(); };
    banner.appendChild(btn);
  }
  document.body.insertBefore(banner, document.body.firstChild.nextSibling);
}

function clearError() {
  lastError = null;
  const banner = document.getElementById('errorBanner');
  if (banner) banner.remove();
}

function showSkeletonStats() {
  document.getElementById('stats').innerHTML = Array(6).fill('<div class="skeleton skeleton-stat"></div>').join('');
}

function showSkeletonTable() {
  document.getElementById('applications').innerHTML = '<tr><td colspan="6">' + Array(5).fill('<div class="skeleton skeleton-row"></div>').join('') + '</td></tr>';
}

async function loadDashboard() {
  clearError();
  showSkeletonStats();
  showSkeletonTable();
  try {
    const [statsRes, appsRes] = await Promise.all([
      apiFetch('/api/stats'),
      apiFetch('/api/applications?limit=100')
    ]);

    if (statsRes.status === 401 || appsRes.status === 401) {
      promptForToken();
      return;
    }

    if (!statsRes.ok) throw new Error('통계 데이터 로딩 실패 (HTTP ' + statsRes.status + ')');
    if (!appsRes.ok) throw new Error('지원 목록 로딩 실패 (HTTP ' + appsRes.status + ')');

    const stats = await statsRes.json();
    const appsData = await appsRes.json();
    applications = appsData.applications || [];

    renderStats(stats);
    renderApplications();
    loadDiscoveredJobs();
  } catch (e) {
    showError(e.message || '데이터 로딩 실패', loadDashboard);
    console.error(e);
  }
}

let pendingLogin = null;
let pendingAuthResolve = null;

function resolveAuthModal(token) {
  const modal = typeof document.getElementById === 'function' ? document.getElementById('authModal') : null;
  if (modal) modal.classList.remove('active');
  const input = typeof document.getElementById === 'function' ? document.getElementById('adminTokenInput') : null;
  if (input) input.value = '';
  if (pendingAuthResolve) {
    const resolve = pendingAuthResolve;
    pendingAuthResolve = null;
    resolve(token || '');
  }
}

function closeAuthModal() {
  resolveAuthModal('');
}

function requestTokenFromModal() {
  const modal = typeof document.getElementById === 'function' ? document.getElementById('authModal') : null;
  const input = typeof document.getElementById === 'function' ? document.getElementById('adminTokenInput') : null;
  if (!modal || !input) return Promise.resolve('');
  if (pendingAuthResolve) {
    input.focus();
    return new Promise((resolve) => {
      const prev = pendingAuthResolve;
      pendingAuthResolve = (val) => {
        prev(val);
        resolve(val);
      };
    });
  }
  input.value = '';
  modal.classList.add('active');
  input.focus();
  return new Promise((resolve) => {
    pendingAuthResolve = resolve;
  });
}

function renderAuthRequiredState() {
  const stats = typeof document.getElementById === 'function' ? document.getElementById('stats') : null;
  if (stats) {
    stats.innerHTML = '';
    const notice = document.createElement('div');
    notice.className = 'stat-card';
    notice.textContent = '관리자 인증이 필요합니다.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.dataset.action = 'open-auth';
    btn.textContent = '관리자 로그인';
    notice.appendChild(document.createTextNode(' '));
    notice.appendChild(btn);
    stats.appendChild(notice);
  }
  const apps = typeof document.getElementById === 'function' ? document.getElementById('applications') : null;
  if (apps) {
    apps.innerHTML = '<tr><td colspan="6">관리자 인증 후 지원 현황을 확인할 수 있습니다.</td></tr>';
  }
  showError('관리자 인증이 필요합니다.', () => promptForToken());
}

function promptForToken() {
  if (!pendingLogin) {
    pendingLogin = loginWithToken().finally(() => { pendingLogin = null; });
  }
  return pendingLogin;
}

async function loginWithToken() {
  invalidateLiveStartAvailability('로그인 필요');
  const token = await requestTokenFromModal();
  if (!token) {
    renderAuthRequiredState();
    return 'cancelled';
  }
  try {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { token }
    });
    if (!res.ok) {
      showToast('관리자 인증 실패 (HTTP ' + res.status + ')', true);
      renderAuthRequiredState();
      return 'failed';
    }
    clearError();
    loadAutoApplyAvailability();
    loadDashboard();
    loadResumeSyncState({ preserveDraft: true });
    return 'authenticated';
  } catch (e) {
    showToast('인증 오류: ' + e.message, true);
    renderAuthRequiredState();
    return 'failed';
  }
}

// Also escapes quotes: rendered rows interpolate values into attributes.
function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleDateString('ko-KR');
}

function showToast(msg, isError = false) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = 'toast active' + (isError ? ' error' : '');
  setTimeout(() => toast.classList.remove('active'), 3000);
}

// The page CSP (nonce script-src, no 'unsafe-inline') blocks inline on*
// attributes, so controls declare data-action and one listener dispatches.
const DASHBOARD_ACTIONS = {
  'collect-public-jobs': () => triggerPublicJobsCollect(),
  'refresh-discovered': () => loadDiscoveredJobs(),
  'dismiss-discovered': (el) => updateDiscoveredStatus(el.dataset.id, 'dismissed', { button: el }),
  'promote-discovered': (el) => promoteDiscoveredJob(el.dataset.id, el),
  'job-search': () => triggerJobSearch(),
  'auto-apply': (el) => triggerAutoApply(el.dataset.dryRun === 'true'),
  'daily-report': () => triggerDailyReport(),
  'resume-refresh': () => loadResumeSyncState(),
  'resume-save': () => saveResumeMaster(),
  'profile-sync': (el) => triggerProfileSyncFromDashboard(el.dataset.dryRun === 'true'),
  'open-add': () => openAddModal(),
  'open-auth': () => promptForToken(),
  'close-auth': () => closeAuthModal(),
  'close-modal': () => closeModal(),
  'close-delete': () => closeDeleteModal(),
  'filter-status': (el) => filterByStatus(el.dataset.status || ''),
  'go-page': (el) => goToPage(Number(el.dataset.page)),
  'edit-app': (el) => openEditModal(el.dataset.id),
  'delete-app': (el) => confirmDelete(el.dataset.id)
};

document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'authModal') {
    closeAuthModal();
    return;
  }
  const el = e.target.closest('[data-action]');
  const action = el && DASHBOARD_ACTIONS[el.dataset.action];
  if (action) action(el);
});

document.addEventListener('submit', (e) => {
  if (!e.target || e.target.id !== 'authForm') return;
  e.preventDefault();
  const input = typeof document.getElementById === 'function' ? document.getElementById('adminTokenInput') : null;
  const token = input ? input.value.trim() : '';
  if (!token) {
    if (input) input.focus();
    return;
  }
  resolveAuthModal(token);
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('select[data-action="update-status"]');
  if (el) updateStatus(el.dataset.id, el.value, el);
});
`;
