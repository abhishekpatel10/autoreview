import { DEFAULT_SETTINGS, MAX_SAVED_REPORTS, STORAGE_KEYS } from "./constants.js";

function getSyncArea(storageImpl) {
  return storageImpl?.sync || chrome.storage.sync;
}

function getLocalArea(storageImpl) {
  return storageImpl?.local || chrome.storage.local;
}

export async function loadSettings(storageImpl) {
  const area = getSyncArea(storageImpl);
  const result = await area.get(STORAGE_KEYS.SETTINGS);
  return {
    ...DEFAULT_SETTINGS,
    ...(result?.[STORAGE_KEYS.SETTINGS] || {}),
  };
}

export async function saveSettings(partialSettings, storageImpl) {
  const current = await loadSettings(storageImpl);
  const next = {
    ...current,
    ...partialSettings,
  };
  const area = getSyncArea(storageImpl);
  await area.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function loadReports(storageImpl) {
  const area = getLocalArea(storageImpl);
  const result = await area.get(STORAGE_KEYS.REPORTS);
  const list = result?.[STORAGE_KEYS.REPORTS];
  return Array.isArray(list) ? list : [];
}

export async function saveReport(report, storageImpl) {
  const reports = await loadReports(storageImpl);
  const filtered = reports.filter((item) => item.id !== report.id);
  const next = [report, ...filtered].slice(0, MAX_SAVED_REPORTS);
  const area = getLocalArea(storageImpl);
  await area.set({ [STORAGE_KEYS.REPORTS]: next });
  return report;
}

export async function getReportById(reportId, storageImpl) {
  const reports = await loadReports(storageImpl);
  return reports.find((item) => item.id === reportId) || null;
}

export async function updateReportChecklist(reportId, checkedIndices, customItems, storageImpl) {
  const reports = await loadReports(storageImpl);
  const index = reports.findIndex((item) => item.id === reportId);
  if (index === -1) return null;

  const updated = {
    ...reports[index],
    checklistState: {
      checked: Array.isArray(checkedIndices) ? [...new Set(checkedIndices)] : [],
      customItems: Array.isArray(customItems) ? customItems : reports[index]?.checklistState?.customItems || [],
    },
    updatedAt: new Date().toISOString(),
  };

  const next = [...reports];
  next[index] = updated;
  const area = getLocalArea(storageImpl);
  await area.set({ [STORAGE_KEYS.REPORTS]: next });
  return updated;
}

export async function updateReportReplies(reportId, repliesMap, storageImpl) {
  const reports = await loadReports(storageImpl);
  const index = reports.findIndex((item) => item.id === reportId);
  if (index === -1) return null;

  const updated = {
    ...reports[index],
    replies: {
      ...(reports[index].replies || {}),
      ...(repliesMap || {}),
    },
    updatedAt: new Date().toISOString(),
  };

  const next = [...reports];
  next[index] = updated;
  const area = getLocalArea(storageImpl);
  await area.set({ [STORAGE_KEYS.REPORTS]: next });
  return updated;
}

export async function deleteReport(reportId, storageImpl) {
  const reports = await loadReports(storageImpl);
  const next = reports.filter((item) => item.id !== reportId);
  const area = getLocalArea(storageImpl);
  await area.set({ [STORAGE_KEYS.REPORTS]: next });
  return next;
}

export async function clearAllReports(storageImpl) {
  const area = getLocalArea(storageImpl);
  await area.set({ [STORAGE_KEYS.REPORTS]: [] });
  return [];
}

export function createReportId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `rep_${Date.now()}_${rand}`;
}
