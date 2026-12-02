export const DASHBOARD_SCRIPT_RESUME_SYNC = `
function formatResumeJson(data) {
  return JSON.stringify(data, null, 2);
}

function parseResumePayload() {
  const raw = document.getElementById('resumePayload').value.trim();
  if (!raw) throw new Error('이력서 JSON을 입력하세요.');
  return JSON.parse(raw);
}

function renderResumeSyncHistory(history) {
  const container = document.getElementById('resumeSyncHistory');
  if (!history || history.length === 0) {
    container.innerHTML = '<div class="empty-state">동기화 이력이 없습니다.</div>';
    return;
  }

  container.innerHTML = history.map((item) => {
    const summary = item.result?.wanted?.message || item.result?.wanted?.error || '-';
    return '<div class="stat">'
      + '<div class="stat-value">' + escapeHtml(item.status || '-') + '</div>'
      + '<div class="stat-label">' + escapeHtml((item.platforms || []).join(', ') || '플랫폼 미상') + '</div>'
      + '<div class="stat-label">' + escapeHtml(formatDate(item.updatedAt || item.createdAt)) + '</div>'
      + '<div class="stat-label">' + escapeHtml(summary) + '</div>'
      + '</div>';
  }).join('');
}

function renderResumeSessionState(sessionStatus) {
  const container = document.getElementById('resumeSessionState');
  const wanted = sessionStatus?.wanted;
  if (!wanted) {
    container.innerHTML = '<div class="empty-state">저장된 원티드 세션이 없습니다.</div>';
    return;
  }

  const authText = wanted.authenticated ? '저장된 세션 있음' : '저장된 세션을 읽을 수 없습니다.';
  container.innerHTML = '<div class="stat">'
    + '<div class="stat-value">' + escapeHtml(authText) + '</div>'
    + '<div class="stat-label">' + escapeHtml(wanted.email || '-') + '</div>'
    + '<div class="stat-label">' + escapeHtml(formatDate(wanted.updatedAt || wanted.updated_at || '')) + '</div>'
    + '</div>';
}

function showResumeSyncStatus(message, type = 'info') {
  const container = document.getElementById('resumeSyncStatus');
  const target = document.getElementById('resumeSyncMessage');
  container.style.display = 'block';
  target.textContent = message;
  container.style.borderLeft = type === 'success' ? '3px solid #10b981'
    : type === 'error' ? '3px solid #ef4444'
    : '3px solid #3b82f6';
}

let resumeDraftRevision = 0;
let resumeDraftEdited = false;

function markResumeDraftEdited() {
  resumeDraftEdited = true;
  document.getElementById('masterResumeLoadState').textContent = '';
  return ++resumeDraftRevision;
}

for (const id of ['masterResumeId', 'targetResumeId', 'resumePayload']) {
  document.getElementById(id).addEventListener('input', markResumeDraftEdited);
}

async function readResumeState(url) {
  const response = await apiFetch(url);
  if (!response.ok) throw new Error('HTTP ' + response.status, { cause: response.status });
  return response.json();
}

async function loadMasterResume() {
  const revision = ++resumeDraftRevision;
  const masterState = document.getElementById('masterResumeLoadState');
  masterState.textContent = '원본 이력서를 불러오는 중…';
  const resumeId = document.getElementById('masterResumeId').value.trim() || 'master';
  try {
    const master = await readResumeState('/api/resume/master?resumeId=' + encodeURIComponent(resumeId));
    if (revision !== resumeDraftRevision) return;
    currentMasterResume = master.resume;
    document.getElementById('resumePayload').value = formatResumeJson(master.resume);
    document.getElementById('targetResumeId').value = master.meta?.targetResumeId || '';
    resumeDraftEdited = false;
    masterState.textContent = '';
  } catch (error) {
    if (revision !== resumeDraftRevision) return;
    masterState.textContent = error.cause === 404
      ? '이 키로 저장된 원본 이력서가 없습니다. 입력한 JSON은 그대로 유지됩니다.'
      : '원본 이력서를 불러오지 못했습니다 (' + error.message + '). 입력한 JSON은 그대로 유지됩니다.';
  }
}

async function loadResumeSyncState({ preserveDraft = false } = {}) {
  if (preserveDraft && resumeDraftEdited) return loadResumeSyncDetails();
  await Promise.all([loadMasterResume(), loadResumeSyncDetails()]);
}

async function loadResumeSyncDetails() {
  await Promise.all([
    readResumeState('/api/automation/profile-sync/history?limit=10').then(history => {
      renderResumeSyncHistory(history.history || []);
    }).catch(error => {
      document.getElementById('resumeSyncHistory').textContent = '동기화 이력을 불러오지 못했습니다 (' + error.message + ').';
    }),
    readResumeState('/api/auth/status').then(authState => {
      renderResumeSessionState(authState.status || {});
    }).catch(error => {
      document.getElementById('resumeSessionState').textContent = '세션 상태를 불러오지 못했습니다 (' + error.message + ').';
    })
  ]);
}

async function saveResumeMaster() {
  const btn = document.getElementById('saveResumeBtn');
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '저장 중...';

  try {
    const ssotData = parseResumePayload();
    const resumeId = document.getElementById('masterResumeId').value.trim() || 'master';
    const targetResumeId = document.getElementById('targetResumeId').value.trim();
    const revision = ++resumeDraftRevision;
    document.getElementById('masterResumeLoadState').textContent = '';
    const res = await apiFetch('/api/resume/master', {
      method: 'PUT',
      body: { resumeId, targetResumeId, ssotData, source: 'dashboard' }
    });
    if (res.status === 401) { promptForToken(); return; }
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || '저장 실패');
    showResumeSyncStatus('✅ 마스터 이력서 저장 완료', 'success');
    showToast('이력서 저장 완료');
    if (revision === resumeDraftRevision) {
      currentMasterResume = ssotData;
      resumeDraftEdited = false;
      await loadResumeSyncState();
    } else {
      await loadResumeSyncDetails();
    }
  } catch (e) {
    showResumeSyncStatus('❌ 저장 실패: ' + e.message, 'error');
    showToast('이력서 저장 실패', true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

async function triggerProfileSyncFromDashboard(dryRun) {
  const btn = dryRun ? document.getElementById('resumeDryRunBtn') : document.getElementById('resumeSyncBtn');
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = dryRun ? '점검 중…' : '반영 중…';

  try {
    const ssotData = parseResumePayload();
    const resumeId = document.getElementById('masterResumeId').value.trim() || 'master';
    const targetResumeId = document.getElementById('targetResumeId').value.trim();
    const res = await apiFetch('/api/automation/profile-sync', {
      method: 'POST',
      body: { resumeId, targetResumeId, dryRun, platforms: ['wanted'], ssotData }
    });
    if (res.status === 401) { promptForToken(); return; }
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.platformResults?.wanted?.error || data.error || 'HTTP ' + res.status);
    const wantedMessage = data.platformResults?.wanted?.message || (dryRun ? '원티드 동기화 점검 완료' : '원티드 동기화 완료');
    showResumeSyncStatus('✅ ' + wantedMessage, 'success');
    showToast(dryRun ? '원티드 동기화 점검 완료' : '원티드 동기화 완료');
    await loadResumeSyncDetails();
  } catch (e) {
    showResumeSyncStatus('❌ 동기화 실패: ' + e.message, 'error');
    showToast('이력서 동기화 실패', true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

async function handleResumeFileUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const revision = markResumeDraftEdited();

  try {
    const text = await file.text();
    if (revision !== resumeDraftRevision) return;
    const parsed = JSON.parse(text);
    document.getElementById('resumePayload').value = formatResumeJson(parsed);
    currentMasterResume = parsed;
    showResumeSyncStatus('✅ JSON 파일을 불러왔습니다. 저장 또는 동기화를 실행하세요.', 'success');
  } catch (e) {
    if (revision !== resumeDraftRevision) return;
    showResumeSyncStatus('❌ JSON 파일 파싱 실패: ' + e.message, 'error');
    showToast('JSON 파일 읽기 실패', true);
  }
}
`;
