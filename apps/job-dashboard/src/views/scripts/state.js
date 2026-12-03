export const STATUS_LABELS = Object.freeze({
  saved: '저장됨',
  pending: '대기 중',
  applied: '지원 완료',
  viewed: '열람됨',
  in_progress: '진행 중',
  interview: '면접',
  offer: '합격',
  rejected: '불합격',
  withdrawn: '지원 철회',
  expired: '마감',
});

export const DASHBOARD_SCRIPT_STATE = `
let applications = [];
let discoveredJobs = [];
let currentPage = 1;
const pageSize = 20;
let editingId = null;
let deleteId = null;
let isLoading = false;
let lastError = null;
let kbdHelpVisible = localStorage.getItem('kbdHelpVisible') === 'true';
let currentMasterResume = null;

const statusLabels = ${JSON.stringify(STATUS_LABELS)};
`;
