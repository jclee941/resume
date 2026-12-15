export const DASHBOARD_SCRIPT_AUTOMATION = `
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeModal(); closeDeleteModal(); closeAuthModal(); }
  if (e.key === 'n' && e.ctrlKey) { e.preventDefault(); openAddModal(); }
  if (e.key === '?' && !e.ctrlKey && !e.altKey) { toggleKbdHelp(); }
  if (e.key === 't' && e.ctrlKey) { e.preventDefault(); toggleTheme(); }
});

function initKbdHelp() {
  const toggle = document.createElement('button');
  toggle.className = 'kbd-help-toggle';
  toggle.id = 'kbdToggle';
  toggle.textContent = '⌨';
  toggle.title = '키보드 단축키';
  toggle.onclick = toggleKbdHelp;
  document.body.appendChild(toggle);

  const help = document.createElement('div');
  help.className = 'kbd-help';
  help.id = 'kbdHelp';
  help.style.display = kbdHelpVisible ? 'block' : 'none';
  help.innerHTML = '<h4>단축키</h4><ul><li><span>지원 기록 추가</span><kbd>Ctrl+N</kbd></li><li><span>모달 닫기</span><kbd>Esc</kbd></li><li><span>테마 전환</span><kbd>Ctrl+T</kbd></li><li><span>도움말 토글</span><kbd>?</kbd></li></ul>';
  document.body.appendChild(help);
  if (kbdHelpVisible) toggle.style.display = 'none';
}

function toggleKbdHelp() {
  const help = document.getElementById('kbdHelp');
  const toggle = document.getElementById('kbdToggle');
  kbdHelpVisible = !kbdHelpVisible;
  localStorage.setItem('kbdHelpVisible', kbdHelpVisible);
  help.style.display = kbdHelpVisible ? 'block' : 'none';
  toggle.style.display = kbdHelpVisible ? 'none' : 'flex';
}

function initTheme() {
  const saved = localStorage.getItem('theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  const btn = document.createElement('button');
  btn.className = 'theme-toggle';
  btn.id = 'themeToggle';
  btn.textContent = saved === 'light' ? '🌙' : '☀️';
  btn.title = '테마 전환 (Ctrl+T)';
  btn.onclick = toggleTheme;
  document.querySelector('h1').appendChild(btn);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  const btn = document.getElementById('themeToggle');
  if (btn) btn.textContent = next === 'light' ? '🌙' : '☀️';
}

let liveAvailabilityRevision = 0;
let liveAvailability = { label: '상태 확인 중…', allowed: false };
let liveStartPending = false;

function renderLiveStartButton() {
  const button = document.getElementById('applyBtn');
  button.disabled = liveStartPending || !liveAvailability.allowed;
  button.textContent = liveStartPending ? '시작 요청 중…' : '자동지원 ' + liveAvailability.label;
}

function invalidateLiveStartAvailability(label) {
  ++liveAvailabilityRevision;
  liveAvailability = { label, allowed: false };
  renderLiveStartButton();
}

async function loadAutoApplyAvailability() {
  invalidateLiveStartAvailability('상태 확인 중…');
  const revision = liveAvailabilityRevision;
  let availability = { label: '상태 확인 불가', allowed: false };
  try {
    const response = await apiFetch('/api/auto-apply/status');
    const status = response.ok ? await response.json() : null;
    if (typeof status?.liveStartEnabled === 'boolean') {
      availability = {
        allowed: status.liveStartEnabled,
        label: status.liveStartEnabled ? '실행 요청'
          : status.enabled === false ? '꺼짐' : '실행 불가'
      };
    }
  } catch {
    // A failed read leaves live execution unavailable from this view.
  }
  if (revision === liveAvailabilityRevision) {
    liveAvailability = availability;
    renderLiveStartButton();
  }
}

async function requestAutomationLogin() {
  showAutomationStatus('관리자 인증이 필요합니다.', 'error');
  const outcome = await promptForToken();
  if (outcome === 'authenticated') {
    showAutomationStatus('로그인했습니다. 작업을 다시 요청하세요.', 'success');
  } else if (outcome === 'cancelled') {
    showAutomationStatus('관리자 인증을 취소했습니다. 작업을 실행하려면 다시 로그인하세요.', 'error');
  } else {
    showAutomationStatus('관리자 인증에 실패했습니다. 작업을 다시 요청해 로그인하세요.', 'error');
  }
}

const PUBLIC_JOBS_COLLECT_BATCHES = [
  { label: '빅테크·유니콘', sources: ['toss', 'coupang', 'krafton', 'woowahan', 'greeting'] },
  { label: '채용포털·국내빅테크', sources: ['jumpit', 'jobkorea', 'naver', 'kakao', 'line', 'daangn', 'amazon'] },
  { label: '공공기관', sources: ['alio', 'gojobs', 'cleaneye'] },
];

async function triggerPublicJobsCollect() {
  const btn = document.getElementById('collectBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '수집 중...';
  }

  let savedTotal = 0;
  let failedBatches = 0;
  let lastError = '';

  try {
    for (let i = 0; i < PUBLIC_JOBS_COLLECT_BATCHES.length; i++) {
      const batch = PUBLIC_JOBS_COLLECT_BATCHES[i];
      showAutomationStatus(
        '🌐 공고 수집 중 (' + (i + 1) + '/' + PUBLIC_JOBS_COLLECT_BATCHES.length + ': ' + batch.label + ')...'
      );
      const res = await apiFetch('/api/public-jobs/collect', {
        method: 'POST',
        body: { sources: batch.sources }
      });
      if (res.status === 401) { await requestAutomationLogin(); return; }
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        savedTotal += Object.values(data.sources || {}).reduce((acc, s) => acc + (s?.saved || 0), 0);
        await loadDiscoveredJobs();
      } else {
        failedBatches += 1;
        lastError = data.error || ('HTTP ' + res.status);
      }
    }

    if (failedBatches === PUBLIC_JOBS_COLLECT_BATCHES.length) {
      throw new Error(lastError || '모든 소스 수집 실패');
    }
    const statusLabel = failedBatches > 0 ? 'partial' : 'success';
    showAutomationStatus('✅ 수집 완료 (' + statusLabel + ', 저장 ' + savedTotal + '건)', 'success');
    showToast('공고 수집 완료 (' + savedTotal + '건)');
  } catch (e) {
    showAutomationStatus('❌ 수집 실패: ' + e.message, 'error');
    showToast('수집 실패', true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🌐 전체 공고 수집';
    }
  }
}

async function loadDiscoveredJobs() {
  const tbody = document.getElementById('discoveredJobs');
  if (!tbody) return;
  const source = document.getElementById('discoveredSourceFilter')?.value || '';
  const q = document.getElementById('discoveredSearchBox')?.value?.trim() || '';
  const params = new URLSearchParams({ limit: '50', openOnly: 'true' });
  if (source) params.set('source', source);
  if (q) params.set('q', q);

  try {
    const res = await apiFetch('/api/public-jobs?' + params.toString());
    if (res.status === 401) return;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    discoveredJobs = data.jobs || [];
    renderDiscoveredSummary(data.bySource || {}, data.total || 0);
    renderDiscoveredJobs();
  } catch (e) {
    tbody.innerHTML = '<tr><td colspan="6">발견 공고 로딩 실패: ' + escapeHtml(e.message) + '</td></tr>';
  }
}

const discoveredBusyIds = new Set();

function isSafeHttpUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

function renderDiscoveredSummary(bySource, total) {
  const container = document.getElementById('discoveredSummary');
  if (!container) return;
  const entries = Object.entries(bySource);
  if (entries.length === 0) {
    container.innerHTML = '<div class="stat"><div class="stat-value">0</div><div class="stat-label">열린 발견 공고</div></div>';
    return;
  }
  const top = entries.slice(0, 8);
  const overflowCount = entries.slice(8).reduce((acc, [, cnt]) => acc + Number(cnt || 0), 0);
  const chips = top.map(([src, cnt]) =>
    '<div class="stat"><div class="stat-value">' + Number(cnt) + '</div><div class="stat-label">' + escapeHtml(src) + '</div></div>'
  );
  if (overflowCount > 0) {
    chips.push(
      '<div class="stat"><div class="stat-value">' + overflowCount + '</div><div class="stat-label">기타 (' + (entries.length - 8) + ')</div></div>'
    );
  }
  container.innerHTML = '<div class="stat"><div class="stat-value">' + Number(total) + '</div><div class="stat-label">전체 열린 공고</div></div>' + chips.join('');
}

function renderDiscoveredJobs() {
  const tbody = document.getElementById('discoveredJobs');
  if (!tbody) return;
  if (!discoveredJobs.length) {
    tbody.innerHTML = '<tr><td colspan="6">조건에 맞는 발견 공고가 없습니다. "🌐 전체 공고 수집"을 실행해보세요.</td></tr>';
    return;
  }
  tbody.innerHTML = discoveredJobs.map((job) => {
    const link = isSafeHttpUrl(job.sourceUrl)
      ? '<a href="' + escapeHtml(job.sourceUrl.trim()) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(job.position) + '</a>'
      : escapeHtml(job.position);
    const meta = [job.location || '-', job.expiresAt ? '마감 ' + formatDate(job.expiresAt) : '상시'].join(' · ');
    return '<tr>'
      + '<td><span class="badge">' + Number(job.matchScore) + '점</span></td>'
      + '<td>' + escapeHtml(job.company) + '</td>'
      + '<td>' + link + '</td>'
      + '<td>' + escapeHtml(job.source) + '</td>'
      + '<td class="hide-mobile">' + escapeHtml(meta) + '</td>'
      + '<td>'
      + '<button class="btn btn-primary btn-sm" data-action="promote-discovered" data-id="' + escapeHtml(job.id) + '">지원추가</button> '
      + '<button class="btn btn-secondary btn-sm" data-action="dismiss-discovered" data-id="' + escapeHtml(job.id) + '">패스</button>'
      + '</td>'
      + '</tr>';
  }).join('');
}

async function updateDiscoveredStatus(id, status, opts = {}) {
  const { silent = false, reload = true, button = null } = opts;
  if (!id || (!silent && discoveredBusyIds.has(id))) return false;
  if (!silent) discoveredBusyIds.add(id);
  if (button) button.disabled = true;
  try {
    const res = await apiFetch('/api/public-jobs/' + encodeURIComponent(id) + '/status', {
      method: 'PUT',
      body: { status }
    });
    if (res.status === 401) { await requestAutomationLogin(); return false; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    discoveredJobs = discoveredJobs.filter((j) => j.id !== id);
    renderDiscoveredJobs();
    if (reload) await loadDiscoveredJobs();
    if (!silent) showToast(status === 'dismissed' ? '패스 처리됨' : '상태 업데이트됨');
    return true;
  } catch (e) {
    if (!silent) showToast('상태 변경 실패: ' + e.message, true);
    return false;
  } finally {
    if (!silent) discoveredBusyIds.delete(id);
    if (button) button.disabled = false;
  }
}

async function promoteDiscoveredJob(id, button = null) {
  if (!id || discoveredBusyIds.has(id)) return;
  const job = discoveredJobs.find((j) => j.id === id);
  if (!job) return;
  discoveredBusyIds.add(id);
  if (button) button.disabled = true;
  try {
    const res = await apiFetch('/api/applications', {
      method: 'POST',
      body: {
        id: job.id,
        company: job.company,
        position: job.position,
        source: job.source,
        sourceUrl: isSafeHttpUrl(job.sourceUrl) ? job.sourceUrl.trim() : null,
        location: job.location,
        matchScore: job.matchScore,
        status: 'saved',
        notes: 'discovered:' + job.id
      }
    });
    if (res.status === 401) { await requestAutomationLogin(); return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const updated = await updateDiscoveredStatus(id, 'saved', { silent: true, reload: false });
    if (!updated) throw new Error('발견 공고 상태 업데이트 실패');
    await loadDashboard();
    showToast('지원 목록에 저장됨');
  } catch (e) {
    showToast('지원 추가 실패: ' + e.message, true);
  } finally {
    discoveredBusyIds.delete(id);
    if (button) button.disabled = false;
  }
}

async function triggerJobSearch() {
  const btn = document.getElementById('searchBtn');
  btn.disabled = true;
  btn.textContent = '검색 중...';
  showAutomationStatus('🔍 원티드 공고를 검색하고 있습니다.');

  try {
    const res = await apiFetch('/api/automation/search', {
      method: 'POST',
      body: { minScore: 60 }
    });
    if (res.status === 401) { await requestAutomationLogin(); return; }
    const data = await res.json();
    if (res.ok && data.success) {
      const partial = data.status === 'partial';
      const result = (partial ? '일부 검색어를 조회하지 못했습니다. ' : '')
        + '원티드 검색 결과에서 새 공고 ' + data.inserted + '건을 저장했습니다.';
      showAutomationStatus(result, partial ? 'info' : 'success');
      showToast(result);
      if (data.inserted > 0) await loadDashboard();
    } else {
      throw new Error(res.status === 502 ? '원티드 검색 결과를 불러오지 못했습니다.' : (data.error || 'HTTP ' + res.status));
    }
  } catch (e) {
    showAutomationStatus('❌ 검색 실패: ' + e.message, 'error');
    showToast('검색 실패', true);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 원티드 검색';
  }
}

async function triggerAutoApply(dryRun) {
  const btn = dryRun ? document.getElementById('dryRunBtn') : document.getElementById('applyBtn');
  const originalText = btn.textContent;
  if (!dryRun) liveStartPending = true;
  btn.disabled = true;
  btn.textContent = '시작 요청 중…';
  showAutomationStatus(dryRun ? '자동지원 테스트 시작을 요청하고 있습니다.' : '자동지원 시작을 요청하고 있습니다.');

  try {
    const res = await apiFetch('/api/auto-apply/start', {
      method: 'POST',
      body: { dryRun }
    });
    if (res.status === 401) { await requestAutomationLogin(); return; }
    const data = await res.json();
    if (res.status === 409) {
      if (!dryRun) invalidateLiveStartAvailability('꺼짐');
      showAutomationStatus('자동지원이 꺼져 있어 실행할 수 없습니다.', 'error');
      showToast('자동지원이 비활성화됨', true);
      return;
    }
    if (res.ok && data.success) {
      showAutomationStatus((dryRun ? '자동지원 테스트 시작 요청을 접수했습니다.' : '자동지원 시작 요청을 접수했습니다.') + ' (실행 ID ' + data.instanceId + ')', 'success');
      showToast(dryRun ? '테스트 시작 요청 접수' : '자동지원 시작 요청 접수');
    } else {
      throw new Error(data.error || 'HTTP ' + res.status);
    }
  } catch (e) {
    showAutomationStatus('❌ 실패: ' + e.message, 'error');
    showToast('실패', true);
  } finally {
    if (dryRun) {
      btn.disabled = false;
      btn.textContent = originalText;
    } else {
      liveStartPending = false;
      renderLiveStartButton();
    }
  }
}

async function triggerDailyReport() {
  showAutomationStatus('📊 일일 리포트 생성 중...');
  try {
    const res = await apiFetch('/api/automation/report', { method: 'POST' });
    if (res.status === 401) { await requestAutomationLogin(); return; }
    const data = await res.json();
    if (res.ok && data.success) {
      showAutomationStatus('일일 리포트를 생성했습니다. 전체 기록 ' + data.report.summary.total + '건, 오늘(UTC) 추가 ' + data.report.summary.newToday + '건입니다.', 'success');
      showToast('일일 리포트 생성 완료');
    } else {
      throw new Error(data.error || 'HTTP ' + res.status);
    }
  } catch (e) {
    showAutomationStatus('❌ 실패: ' + e.message, 'error');
    showToast('실패', true);
  }
}

function showAutomationStatus(msg, type = 'info') {
  const container = document.getElementById('automationStatus');
  const message = document.getElementById('automationMessage');
  container.style.display = 'block';
  message.textContent = msg;
  container.style.borderLeft = type === 'success' ? '3px solid #10b981'
    : type === 'error' ? '3px solid #ef4444'
    : '3px solid #3b82f6';
}

initTheme();
initKbdHelp();
loadAutoApplyAvailability();
loadDashboard();
loadResumeSyncState();
document.getElementById('resumeUploadFile').addEventListener('change', handleResumeFileUpload);
document.getElementById('discoveredSourceFilter')?.addEventListener('change', loadDiscoveredJobs);
let discoveredSearchTimer = null;
document.getElementById('discoveredSearchBox')?.addEventListener('input', () => {
  clearTimeout(discoveredSearchTimer);
  discoveredSearchTimer = setTimeout(loadDiscoveredJobs, 250);
});
`;
