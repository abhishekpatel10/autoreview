import {
  ACTIONS,
  CACHE_TTL_MS,
  PROVIDERS,
  REPLY_TONES,
  detectPlatformFromUrl,
  getSentimentTier,
} from "./src/shared/constants.js";
import {
  buildReportCsv,
  buildReportMarkdown,
  computeReviewStats,
  escapeHtml,
  slugifyFilename,
} from "./src/shared/exporters.js";

const state = {
  settings: null,
  activeTab: null,
  scrapeMode: "current",
  maxPages: 5,
  busy: false,
  scraping: false,
  collectedReviews: [],
  collectedMeta: null,
  sessionReplies: {},
  currentReport: null,
  reports: [],
  severityFilter: "All",
  activeWorkspaceTab: "insights", // "insights" | "replies"
  replyFilter: "all", // "all" | "pending" | "drafted" | "replied"
  generatingReplyIndices: new Set(),
  batchGeneratingReplies: false,
  showingHistory: false,
  previewExpanded: false,
};

const el = {
  btnHistory: document.getElementById("btnHistory"),
  historyCountBadge: document.getElementById("historyCountBadge"),
  btnSettings: document.getElementById("btnSettings"),
  btnQuickSettings: document.getElementById("btnQuickSettings"),
  apiKeyAlert: document.getElementById("apiKeyAlert"),
  errorBanner: document.getElementById("errorBanner"),
  errorText: document.getElementById("errorText"),
  btnDismissError: document.getElementById("btnDismissError"),

  analyzerView: document.getElementById("analyzerView"),
  historyView: document.getElementById("historyView"),
  historyList: document.getElementById("historyList"),
  btnClearHistory: document.getElementById("btnClearHistory"),
  btnCloseHistory: document.getElementById("btnCloseHistory"),

  platformPill: document.getElementById("platformPill"),
  providerPill: document.getElementById("providerPill"),
  modeCurrent: document.getElementById("modeCurrent"),
  modeMulti: document.getElementById("modeMulti"),
  maxPagesWrap: document.getElementById("maxPagesWrap"),
  maxPagesSelect: document.getElementById("maxPagesSelect"),
  btnExtractAnalyze: document.getElementById("btnExtractAnalyze"),
  analyzeSpinner: document.getElementById("analyzeSpinner"),
  analyzeBtnLabel: document.getElementById("analyzeBtnLabel"),
  btnCollectOnly: document.getElementById("btnCollectOnly"),
  btnStopScrape: document.getElementById("btnStopScrape"),
  progressBox: document.getElementById("progressBox"),
  progressText: document.getElementById("progressText"),
  progressCount: document.getElementById("progressCount"),

  cacheHint: document.getElementById("cacheHint"),
  cacheHintText: document.getElementById("cacheHintText"),
  btnLoadCached: document.getElementById("btnLoadCached"),

  scrapedPreviewCard: document.getElementById("scrapedPreviewCard"),
  scrapedCount: document.getElementById("scrapedCount"),
  scrapedMeta: document.getElementById("scrapedMeta"),
  btnAnalyzeCollected: document.getElementById("btnAnalyzeCollected"),
  btnTogglePreview: document.getElementById("btnTogglePreview"),
  reviewPreviewList: document.getElementById("reviewPreviewList"),

  emptyState: document.getElementById("emptyState"),
  workspaceTabs: document.getElementById("workspaceTabs"),
  tabInsights: document.getElementById("tabInsights"),
  tabReplies: document.getElementById("tabReplies"),
  repliesTabCount: document.getElementById("repliesTabCount"),
  repliesWorkspace: document.getElementById("repliesWorkspace"),
  repliesProgressPill: document.getElementById("repliesProgressPill"),
  replyToneSelect: document.getElementById("replyToneSelect"),
  replyLangSelect: document.getElementById("replyLangSelect"),
  replySignatureInput: document.getElementById("replySignatureInput"),
  replyCustomNoteInput: document.getElementById("replyCustomNoteInput"),
  btnDraftAllReplies: document.getElementById("btnDraftAllReplies"),
  batchReplySpinner: document.getElementById("batchReplySpinner"),
  batchReplyLabel: document.getElementById("batchReplyLabel"),
  btnCopyAllReplies: document.getElementById("btnCopyAllReplies"),
  replyFilterPills: document.getElementById("replyFilterPills"),
  replyCardsContainer: document.getElementById("replyCardsContainer"),
  reportDashboard: document.getElementById("reportDashboard"),
  gaugeWrap: document.getElementById("gaugeWrap"),
  gaugeArc: document.getElementById("gaugeArc"),
  scoreValue: document.getElementById("scoreValue"),
  reportPropertyTitle: document.getElementById("reportPropertyTitle"),
  sentimentBadge: document.getElementById("sentimentBadge"),
  reportPlatformTag: document.getElementById("reportPlatformTag"),
  reportTimestamp: document.getElementById("reportTimestamp"),
  kpiReviews: document.getElementById("kpiReviews"),
  kpiAvgRating: document.getElementById("kpiAvgRating"),
  kpiIssues: document.getElementById("kpiIssues"),
  languageNotice: document.getElementById("languageNotice"),
  truncationNotice: document.getElementById("truncationNotice"),
  ratingDistChart: document.getElementById("ratingDistChart"),

  praisesContainer: document.getElementById("praisesContainer"),
  severityFilters: document.getElementById("severityFilters"),
  issuesContainer: document.getElementById("issuesContainer"),
  checklistCounter: document.getElementById("checklistCounter"),
  checklistProgressBar: document.getElementById("checklistProgressBar"),
  checklistContainer: document.getElementById("checklistContainer"),
  addTaskForm: document.getElementById("addTaskForm"),
  customTaskInput: document.getElementById("customTaskInput"),
  staffPerformanceText: document.getElementById("staffPerformanceText"),
  modelMetaTag: document.getElementById("modelMetaTag"),
  btnExportPdf: document.getElementById("btnExportPdf"),
  btnExportCsv: document.getElementById("btnExportCsv"),
  btnCopyMd: document.getElementById("btnCopyMd"),
  toast: document.getElementById("toast"),
};

/* ------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------ */
let toastTimer = null;
function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 2600);
}

function showError(msg) {
  el.errorText.textContent = msg;
  el.errorBanner.classList.remove("hidden");
}

function hideError() {
  el.errorBanner.classList.add("hidden");
  el.errorText.textContent = "";
}

function sendRuntimeMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

/**
 * Ensure content.js is injected into the active tab (handles tabs opened before extension install).
 */
async function ensureContentScript(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { action: ACTIONS.PING });
    if (ping?.ok) return ping;
  } catch {
    // Not yet injected — inject programmatically
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    return await chrome.tabs.sendMessage(tabId, { action: ACTIONS.PING });
  } catch (err) {
    throw new Error(
      `Cannot access this page (${err?.message || "restricted browser page"}). Navigate to Booking.com, Airbnb, or Google Reviews.`
    );
  }
}

function formatPlatformLabel(platform) {
  if (platform === "booking") return "Booking.com";
  if (platform === "airbnb") return "Airbnb";
  if (platform === "google") return "Google Reviews";
  return platform || "Web Page";
}

function setBusyState(busy, { scraping = false, buttonLabel = "Extract & Analyze", progressMsg = "" } = {}) {
  state.busy = busy;
  state.scraping = scraping;

  el.btnExtractAnalyze.disabled = busy;
  el.btnCollectOnly.disabled = busy;
  el.btnAnalyzeCollected.disabled = busy;
  el.analyzeBtnLabel.textContent = buttonLabel;
  el.analyzeSpinner.classList.toggle("hidden", !busy);
  el.btnStopScrape.classList.toggle("hidden", !scraping);

  if (busy && progressMsg) {
    el.progressText.textContent = progressMsg;
    el.progressBox.classList.remove("hidden");
  } else if (!busy) {
    el.progressBox.classList.add("hidden");
  }
}

/* ------------------------------------------------------------------
 * Settings, Active Tab & Cache Check
 * ------------------------------------------------------------------ */
async function refreshSettings() {
  const res = await sendRuntimeMessage({ action: ACTIONS.GET_SETTINGS });
  if (!res?.ok) return;
  state.settings = res.settings;

  const isNvidia = state.settings.provider === PROVIDERS.NVIDIA;
  const activeKey = isNvidia ? state.settings.nvidiaApiKey : state.settings.geminiApiKey;
  const activeModel =
    state.settings.customModel || (isNvidia ? state.settings.nvidiaModel : state.settings.geminiModel);

  el.providerPill.textContent = isNvidia ? `NVIDIA · ${activeModel.split("/").pop()}` : `Gemini · ${activeModel}`;
  el.apiKeyAlert.classList.toggle("hidden", Boolean(activeKey && activeKey.trim()));

  // Apply default scrape & reply preferences
  setScrapeMode(state.settings.defaultScrapeMode || "current");
  const pages = String(state.settings.defaultMaxPages || 5);
  if ([...el.maxPagesSelect.options].some((o) => o.value === pages)) {
    el.maxPagesSelect.value = pages;
    state.maxPages = Number(pages);
  }
  if (state.settings.defaultReplyTone && el.replyToneSelect.options.length) {
    el.replyToneSelect.value = state.settings.defaultReplyTone;
  }
  if (state.settings.defaultReplyLanguage) {
    el.replyLangSelect.value = state.settings.defaultReplyLanguage;
  }
  if (!el.replySignatureInput.value && state.settings.replySignature) {
    el.replySignatureInput.value = state.settings.replySignature;
  }
}

async function refreshReports() {
  const res = await sendRuntimeMessage({ action: ACTIONS.GET_REPORTS });
  state.reports = res?.ok && Array.isArray(res.reports) ? res.reports : [];
  el.historyCountBadge.textContent = `(${state.reports.length})`;
  if (state.showingHistory) {
    renderHistoryList();
  }
}

async function refreshActiveTabStatus() {
  state.activeTab = await getActiveTab();
  const info = detectPlatformFromUrl(state.activeTab?.url);

  el.platformPill.className = "pill";
  if (info.supported) {
    el.platformPill.classList.add("pill-supported");
    el.platformPill.textContent = `● ${info.name} detected`;
  } else if (info.id === "generic") {
    el.platformPill.classList.add("pill-warn");
    el.platformPill.textContent = `○ ${info.name} (Generic mode)`;
  } else {
    el.platformPill.classList.add("pill-danger");
    el.platformPill.textContent = `✕ ${info.name}`;
  }

  checkCachedReportForActiveTab();
}

function checkCachedReportForActiveTab() {
  const currentUrl = state.activeTab?.url;
  if (!currentUrl || !state.reports.length) {
    el.cacheHint.classList.add("hidden");
    return;
  }

  const normalizedUrl = currentUrl.split("#")[0];
  const cached = state.reports.find((r) => {
    if (!r.url) return false;
    const sameUrl = r.url.split("#")[0] === normalizedUrl;
    const fresh = Date.now() - new Date(r.createdAt).getTime() <= CACHE_TTL_MS;
    return sameUrl && fresh;
  });

  if (cached && state.currentReport?.id !== cached.id) {
    el.cacheHintText.textContent = `Cached analysis found (${cached.analysis?.sentiment_score}/100, ${cached.meta?.analyzedCount || cached.reviews?.length || 0} reviews).`;
    el.btnLoadCached.dataset.reportId = cached.id;
    el.cacheHint.classList.remove("hidden");
  } else {
    el.cacheHint.classList.add("hidden");
  }
}

function setScrapeMode(mode) {
  state.scrapeMode = mode === "multipage" ? "multipage" : "current";
  el.modeCurrent.classList.toggle("active", state.scrapeMode === "current");
  el.modeMulti.classList.toggle("active", state.scrapeMode === "multipage");
  el.maxPagesWrap.classList.toggle("hidden", state.scrapeMode !== "multipage");
}

/* ------------------------------------------------------------------
 * Scraping & Analysis Workflow (Phase 5 Message Passing)
 * ------------------------------------------------------------------ */
async function scrapeActiveTabReviews() {
  hideError();
  const tab = await getActiveTab();
  if (!tab?.id) {
    throw new Error("No active browser tab found.");
  }
  state.activeTab = tab;

  const pageMeta = await ensureContentScript(tab.id);
  el.progressCount.textContent = "0";
  setBusyState(true, {
    scraping: state.scrapeMode === "multipage",
    buttonLabel: "Scraping...",
    progressMsg:
      state.scrapeMode === "multipage"
        ? `Scraping up to ${state.maxPages} pages on ${formatPlatformLabel(pageMeta?.platform)}...`
        : `Collecting reviews from current page...`,
  });

  const scrapeResult = await chrome.tabs.sendMessage(tab.id, {
    action: ACTIONS.SCRAPE_REVIEWS,
    options: {
      mode: state.scrapeMode,
      maxPages: state.maxPages,
    },
  });

  if (!scrapeResult?.ok) {
    throw new Error(scrapeResult?.error || "Failed to scrape reviews from the page.");
  }

  if (!Array.isArray(scrapeResult.reviews) || scrapeResult.reviews.length === 0) {
    throw new Error(
      "No guest reviews were found on this page. Scroll down to the Reviews section (or open the Reviews modal on Airbnb/Booking.com) and try again."
    );
  }

  state.collectedReviews = scrapeResult.reviews;
  state.collectedMeta = {
    platform: scrapeResult.platform,
    propertyName: scrapeResult.propertyName,
    url: scrapeResult.url,
    pagesScraped: scrapeResult.pagesScraped || 1,
  };
  state.sessionReplies = {};

  renderScrapedPreview();
  syncWorkspaceVisibility();
  renderRepliesWorkspace();
  return scrapeResult;
}

async function runAiAnalysis(reviews, meta) {
  hideError();
  await refreshSettings();
  const isNvidia = state.settings?.provider === PROVIDERS.NVIDIA;
  const activeKey = isNvidia ? state.settings?.nvidiaApiKey : state.settings?.geminiApiKey;
  if (!activeKey || !activeKey.trim()) {
    throw new Error(
      `Please configure your ${isNvidia ? "NVIDIA NIM" : "Google Gemini"} API key in Settings before analyzing.`
    );
  }

  el.progressCount.textContent = String(reviews.length);
  setBusyState(true, {
    scraping: false,
    buttonLabel: "Analyzing...",
    progressMsg: `Analyzing ${reviews.length} review(s) with ${isNvidia ? "NVIDIA NIM" : "Google Gemini"}...`,
  });

  const response = await sendRuntimeMessage({
    action: ACTIONS.ANALYZE,
    data: reviews,
    meta,
  });

  if (!response?.ok || !response.report) {
    throw new Error(response?.error || "AI analysis failed.");
  }

  state.currentReport = response.report;
  // Carry over any session replies drafted before running full analysis
  if (Object.keys(state.sessionReplies).length > 0) {
    const saved = await sendRuntimeMessage({
      action: ACTIONS.SAVE_REPORT_REPLIES,
      reportId: state.currentReport.id,
      replies: state.sessionReplies,
    });
    if (saved?.ok && saved.report) {
      state.currentReport = saved.report;
    }
    state.sessionReplies = {};
  }
  await refreshReports();
  renderReport(state.currentReport);
  renderRepliesWorkspace();
  el.cacheHint.classList.add("hidden");
  showToast("Analysis complete & saved!");
}

async function handleExtractAndAnalyze() {
  try {
    const scraped = await scrapeActiveTabReviews();
    await runAiAnalysis(scraped.reviews, {
      platform: scraped.platform,
      propertyName: scraped.propertyName,
      url: scraped.url,
      pagesScraped: scraped.pagesScraped,
    });
  } catch (err) {
    showError(err?.message || "Unexpected error during analysis.");
  } finally {
    setBusyState(false);
  }
}

async function handleCollectOnly() {
  try {
    const scraped = await scrapeActiveTabReviews();
    // If no report is open yet, take the user straight to the Reply workspace so they can reply immediately!
    if (!state.currentReport) {
      setWorkspaceTab("replies");
    }
    showToast(`Collected ${scraped.reviews.length} review(s).`);
  } catch (err) {
    showError(err?.message || "Failed to collect reviews.");
  } finally {
    setBusyState(false);
  }
}

async function handleAnalyzeCollected() {
  if (!state.collectedReviews.length) return;
  try {
    await runAiAnalysis(state.collectedReviews, state.collectedMeta || {});
  } catch (err) {
    showError(err?.message || "AI analysis failed.");
  } finally {
    setBusyState(false);
  }
}

async function handleStopScrape() {
  if (!state.activeTab?.id) return;
  try {
    await chrome.tabs.sendMessage(state.activeTab.id, { action: ACTIONS.STOP_SCRAPE });
    el.progressText.textContent = "Stopping after current page...";
  } catch {
    // ignore
  }
}

/* ------------------------------------------------------------------
 * Rendering: Scraped Reviews Preview
 * ------------------------------------------------------------------ */
function renderScrapedPreview() {
  const count = state.collectedReviews.length;
  el.scrapedPreviewCard.classList.toggle("hidden", count === 0);
  if (count === 0) return;

  el.scrapedCount.textContent = String(count);
  const meta = state.collectedMeta || {};
  el.scrapedMeta.textContent = `${meta.propertyName || "Property"} · ${formatPlatformLabel(meta.platform)} · ${meta.pagesScraped || 1} page(s)`;

  const previewHtml = state.collectedReviews
    .slice(0, 25)
    .map((r) => {
      const ratingText = r.rating != null ? `★ ${r.rating}/${r.ratingScale || 10}` : "No rating";
      const pos = r.positiveText ? `<div><strong>+:</strong> ${escapeHtml(r.positiveText)}</div>` : "";
      const neg = r.negativeText ? `<div><strong>-:</strong> ${escapeHtml(r.negativeText)}</div>` : "";
      const txt = !pos && !neg && r.text ? `<div>${escapeHtml(r.text)}</div>` : "";
      const room = r.roomType ? `<span class="muted"> · ${escapeHtml(r.roomType)}</span>` : "";
      return `
        <div class="review-mini">
          <div class="review-mini-head">
            <span>${escapeHtml(r.author || "Guest")}${room}</span>
            <span>${escapeHtml(ratingText)}</span>
          </div>
          ${r.date ? `<div class="muted" style="margin-bottom:4px;">${escapeHtml(r.date)}</div>` : ""}
          ${pos}${neg}${txt}
        </div>
      `;
    })
    .join("");

  el.reviewPreviewList.innerHTML =
    previewHtml +
    (count > 25 ? `<div class="muted" style="text-align:center;padding:4px;">Showing first 25 of ${count} reviews.</div>` : "");
}

/* ------------------------------------------------------------------
 * Rendering: Workspace Tabs & AI Review Replies
 * ------------------------------------------------------------------ */
function getActiveReviewsSource() {
  if (state.currentReport && Array.isArray(state.currentReport.reviews) && state.currentReport.reviews.length) {
    return {
      reviews: state.currentReport.reviews,
      replies: state.currentReport.replies || {},
      reportId: state.currentReport.id,
      meta: {
        propertyName: state.currentReport.propertyName,
        platform: state.currentReport.platform,
        url: state.currentReport.url,
      },
    };
  }
  return {
    reviews: state.collectedReviews || [],
    replies: state.sessionReplies || {},
    reportId: null,
    meta: state.collectedMeta || {},
  };
}

function syncWorkspaceVisibility() {
  const { reviews } = getActiveReviewsSource();
  const hasReport = Boolean(state.currentReport?.analysis);
  const hasReviews = reviews.length > 0;

  el.workspaceTabs.classList.toggle("hidden", !hasReport && !hasReviews);
  el.repliesTabCount.textContent = `(${reviews.length})`;
  el.emptyState.classList.toggle("hidden", hasReport || hasReviews);

  if (state.activeWorkspaceTab === "replies" && hasReviews) {
    el.reportDashboard.classList.add("hidden");
    el.repliesWorkspace.classList.remove("hidden");
  } else if (hasReport) {
    state.activeWorkspaceTab = "insights";
    el.reportDashboard.classList.remove("hidden");
    el.repliesWorkspace.classList.add("hidden");
  } else if (hasReviews) {
    state.activeWorkspaceTab = "replies";
    el.reportDashboard.classList.add("hidden");
    el.repliesWorkspace.classList.remove("hidden");
  } else {
    el.reportDashboard.classList.add("hidden");
    el.repliesWorkspace.classList.add("hidden");
  }

  el.tabInsights.classList.toggle("active", state.activeWorkspaceTab === "insights");
  el.tabInsights.setAttribute("aria-selected", String(state.activeWorkspaceTab === "insights"));
  el.tabReplies.classList.toggle("active", state.activeWorkspaceTab === "replies");
  el.tabReplies.setAttribute("aria-selected", String(state.activeWorkspaceTab === "replies"));
}

function setWorkspaceTab(tab) {
  if (tab === "insights" && !state.currentReport?.analysis) {
    showToast("Click 'Analyze with AI' to view the full Insights Report.");
    return;
  }
  state.activeWorkspaceTab = tab === "replies" ? "replies" : "insights";
  syncWorkspaceVisibility();
  if (state.activeWorkspaceTab === "replies") {
    renderRepliesWorkspace();
  }
}

function getReplyOptions() {
  return {
    tone: el.replyToneSelect.value || "warm_professional",
    replyLanguage: el.replyLangSelect.value || "auto",
    signature: el.replySignatureInput.value.trim(),
    customInstruction: el.replyCustomNoteInput.value.trim(),
  };
}

async function saveReplyEntry(index, entryPatch) {
  const src = getActiveReviewsSource();
  const key = String(index);
  const existing = src.replies[key] || { text: "", status: "draft" };
  const merged = {
    ...existing,
    ...entryPatch,
    updatedAt: new Date().toISOString(),
  };

  if (src.reportId && state.currentReport) {
    state.currentReport.replies = {
      ...(state.currentReport.replies || {}),
      [key]: merged,
    };
    const res = await sendRuntimeMessage({
      action: ACTIONS.SAVE_REPORT_REPLIES,
      reportId: src.reportId,
      replies: { [key]: merged },
    });
    if (res?.ok && res.report) {
      state.currentReport = res.report;
      await refreshReports();
    }
  } else {
    state.sessionReplies[key] = merged;
  }
}

function renderRepliesWorkspace() {
  const { reviews, replies } = getActiveReviewsSource();
  el.repliesTabCount.textContent = `(${reviews.length})`;

  let draftedCount = 0;
  let repliedCount = 0;
  reviews.forEach((_r, idx) => {
    const entry = replies[String(idx)];
    if (entry?.text?.trim()) draftedCount += 1;
    if (entry?.status === "replied") repliedCount += 1;
  });

  el.repliesProgressPill.textContent = `${draftedCount}/${reviews.length} drafted · ${repliedCount} replied`;
  el.btnDraftAllReplies.disabled = state.batchGeneratingReplies || reviews.length === 0;
  el.btnCopyAllReplies.disabled = draftedCount === 0;

  if (!reviews.length) {
    el.replyCardsContainer.innerHTML = `<div class="card empty-state"><p>Collect reviews from a page first to draft replies.</p></div>`;
    return;
  }

  const filteredPairs = reviews
    .map((review, index) => ({ review, index, entry: replies[String(index)] || null }))
    .filter(({ entry }) => {
      if (state.replyFilter === "pending") return !entry?.text?.trim();
      if (state.replyFilter === "drafted") return Boolean(entry?.text?.trim()) && entry?.status !== "replied";
      if (state.replyFilter === "replied") return entry?.status === "replied";
      return true;
    });

  if (!filteredPairs.length) {
    el.replyCardsContainer.innerHTML = `<div class="card empty-state"><p>No reviews match the selected filter.</p></div>`;
    return;
  }

  const statusLabels = {
    draft: "Draft",
    copied: "Copied",
    inserted: "Filled on Page",
    replied: "✓ Replied",
  };

  el.replyCardsContainer.innerHTML = filteredPairs
    .map(({ review, index, entry }) => {
      const isGenerating = state.generatingReplyIndices.has(index);
      const hasDraft = Boolean(entry && typeof entry.text === "string");
      const status = entry?.status || "draft";
      const ratingBadge =
        review.rating !== null && review.rating !== undefined
          ? `<span class="pill pill-info">★ ${escapeHtml(review.rating)}/${escapeHtml(review.ratingScale || 10)}</span>`
          : "";
      const roomMeta = review.roomType ? ` · ${escapeHtml(review.roomType)}` : "";
      const dateMeta = review.date ? `<div class="muted">${escapeHtml(review.date)}${roomMeta}</div>` : roomMeta ? `<div class="muted">${roomMeta.slice(3)}</div>` : "";
      const posLine = review.positiveText ? `<div><strong>Liked:</strong> ${escapeHtml(review.positiveText)}</div>` : "";
      const negLine = review.negativeText ? `<div><strong>Disliked:</strong> ${escapeHtml(review.negativeText)}</div>` : "";
      const bodyLine = !posLine && !negLine && review.text ? `<div>${escapeHtml(review.text)}</div>` : "";
      const emptyReviewFallback = !posLine && !negLine && !bodyLine ? `<div class="muted">(Rating-only review)</div>` : "";

      const replySection = hasDraft
        ? `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:6px;">
            <div style="display:flex; gap:5px; align-items:center;">
              <span class="status-pill ${escapeHtml(status)}">${escapeHtml(statusLabels[status] || "Draft")}</span>
              ${entry.detectedLanguage ? `<span class="pill">${escapeHtml(entry.detectedLanguage)}</span>` : ""}
            </div>
            <span class="muted" data-char-count="${index}">${entry.text.length} chars</span>
          </div>
          <textarea class="reply-editor" data-reply-textarea="${index}" placeholder="Edit your reply...">${escapeHtml(entry.text)}</textarea>
          <div class="reply-actions-row">
            <div class="reply-actions-left">
              <button class="btn btn-primary btn-sm" data-copy-reply="${index}" type="button">Copy</button>
              <button class="btn btn-secondary btn-sm" data-fill-reply="${index}" type="button" title="Insert into the reply box on Booking Extranet, Airbnb Host, or Google Business Profile">Fill on Page</button>
            </div>
            <div class="reply-actions-right">
              <button class="btn btn-secondary btn-sm" data-draft-reply="${index}" type="button" ${isGenerating ? "disabled" : ""}>
                ${isGenerating ? "Drafting..." : "↻ Redraft"}
              </button>
              <button class="btn btn-secondary btn-sm" data-toggle-replied="${index}" type="button">
                ${status === "replied" ? "Undo Replied" : "✓ Replied"}
              </button>
            </div>
          </div>
        `
        : `
          <div class="btn-group">
            <button class="btn btn-primary btn-sm" data-draft-reply="${index}" type="button" ${isGenerating ? "disabled" : ""}>
              ${isGenerating ? '<span class="spinner"></span> Drafting...' : "✨ Draft AI Reply"}
            </button>
            <button class="btn btn-secondary btn-sm" data-manual-reply="${index}" type="button">Write Manually</button>
          </div>
        `;

      return `
        <article class="reply-card ${status === "replied" ? "status-replied" : ""}" data-reply-card="${index}">
          <div class="reply-review-head">
            <div>
              <div class="reply-review-author">${escapeHtml(review.author || "Guest")}</div>
              ${dateMeta}
            </div>
            ${ratingBadge}
          </div>
          <div class="reply-review-body">
            ${posLine}${negLine}${bodyLine}${emptyReviewFallback}
          </div>
          ${replySection}
        </article>
      `;
    })
    .join("");
}

async function ensureApiKeyReady() {
  await refreshSettings();
  const isNvidia = state.settings?.provider === PROVIDERS.NVIDIA;
  const activeKey = isNvidia ? state.settings?.nvidiaApiKey : state.settings?.geminiApiKey;
  if (!activeKey || !activeKey.trim()) {
    throw new Error(
      `Please configure your ${isNvidia ? "NVIDIA NIM" : "Google Gemini"} API key in Settings before generating replies.`
    );
  }
}

async function handleDraftSingleReply(index) {
  hideError();
  const src = getActiveReviewsSource();
  const review = src.reviews[index];
  if (!review) return;

  try {
    await ensureApiKeyReady();
    state.generatingReplyIndices.add(index);
    renderRepliesWorkspace();

    const res = await sendRuntimeMessage({
      action: ACTIONS.GENERATE_REPLY,
      review,
      meta: src.meta,
      options: getReplyOptions(),
      reportId: src.reportId,
      reviewIndex: index,
    });

    if (!res?.ok || !res.result) {
      throw new Error(res?.error || "Failed to generate reply.");
    }

    await saveReplyEntry(index, {
      text: res.result.reply,
      detectedLanguage: res.result.detected_language,
      tone: res.result.tone,
      status: "draft",
    });
    showToast(`Reply drafted for ${review.author || "Guest"}!`);
  } catch (err) {
    showError(err?.message || "Could not draft review reply.");
  } finally {
    state.generatingReplyIndices.delete(index);
    renderRepliesWorkspace();
  }
}

async function handleDraftAllReplies() {
  hideError();
  const src = getActiveReviewsSource();
  if (!src.reviews.length) return;

  // Prefer undrafted reviews; if all are drafted already, regenerate all (capped at 45 in ai-client)
  const undrafted = src.reviews
    .map((r, idx) => ({ ...r, __index: idx }))
    .filter((r) => !src.replies[String(r.__index)]?.text?.trim());
  const targets =
    undrafted.length > 0
      ? undrafted
      : src.reviews.map((r, idx) => ({ ...r, __index: idx }));

  try {
    await ensureApiKeyReady();
    state.batchGeneratingReplies = true;
    el.batchReplySpinner.classList.remove("hidden");
    el.batchReplyLabel.textContent = `Drafting ${Math.min(targets.length, 45)} replies...`;
    renderRepliesWorkspace();

    const res = await sendRuntimeMessage({
      action: ACTIONS.GENERATE_BATCH_REPLIES,
      reviews: targets,
      meta: src.meta,
      options: getReplyOptions(),
      reportId: src.reportId,
    });

    if (!res?.ok || !res.result?.replies) {
      throw new Error(res?.error || "Batch reply generation failed.");
    }

    const patch = {};
    const now = new Date().toISOString();
    for (const item of res.result.replies) {
      patch[String(item.index)] = {
        text: item.reply,
        detectedLanguage: item.detected_language,
        tone: res.result.tone,
        status: "draft",
        updatedAt: now,
      };
    }

    if (src.reportId && state.currentReport) {
      state.currentReport.replies = { ...(state.currentReport.replies || {}), ...patch };
      await refreshReports();
    } else {
      Object.assign(state.sessionReplies, patch);
    }

    showToast(`Drafted ${res.result.replies.length} personalized reply(ies)!`);
  } catch (err) {
    showError(err?.message || "Failed to generate batch replies.");
  } finally {
    state.batchGeneratingReplies = false;
    el.batchReplySpinner.classList.add("hidden");
    el.batchReplyLabel.textContent = "✨ Draft Replies for All";
    renderRepliesWorkspace();
  }
}

async function handleFillReplyOnPage(index) {
  hideError();
  const src = getActiveReviewsSource();
  const review = src.reviews[index];
  const entry = src.replies[String(index)];
  if (!review || !entry?.text?.trim()) return;

  try {
    const tab = await getActiveTab();
    if (!tab?.id) throw new Error("No active browser tab found.");
    await ensureContentScript(tab.id);

    const res = await chrome.tabs.sendMessage(tab.id, {
      action: ACTIONS.FILL_REVIEW_REPLY,
      review,
      replyText: entry.text,
    });

    if (!res?.ok) {
      showError(res?.error || "Could not locate a reply box on this page. Use Copy instead.");
      return;
    }

    await saveReplyEntry(index, { status: "inserted" });
    renderRepliesWorkspace();
    showToast("Reply inserted on page! Review and click Post.");
  } catch (err) {
    showError(err?.message || "Failed to insert reply on page.");
  }
}

async function handleCopyAllReplies() {
  const { reviews, replies } = getActiveReviewsSource();
  const blocks = [];
  reviews.forEach((rev, idx) => {
    const entry = replies[String(idx)];
    if (entry?.text?.trim()) {
      blocks.push(`--- ${rev.author || "Guest"} (${rev.date || "Recent"}) ---\n${entry.text.trim()}`);
    }
  });
  if (!blocks.length) {
    showToast("No drafted replies to copy yet.");
    return;
  }
  try {
    await navigator.clipboard.writeText(blocks.join("\n\n"));
    showToast(`Copied ${blocks.length} drafted reply(ies)!`);
  } catch {
    showError("Unable to access clipboard.");
  }
}

/* ------------------------------------------------------------------
 * Rendering: Executive Dashboard
 * ------------------------------------------------------------------ */
function renderReport(report) {
  if (!report || !report.analysis) return;

  syncWorkspaceVisibility();

  const a = report.analysis;
  const score = Math.max(1, Math.min(100, Number(a.sentiment_score) || 50));
  const tier = getSentimentTier(score);

  // Radial gauge animation (r=35 => circumference = 219.91)
  const circumference = 2 * Math.PI * 35;
  const offset = circumference * (1 - score / 100);
  el.gaugeWrap.className = `gauge-wrap ${tier.cssClass}`;
  el.gaugeArc.style.strokeDasharray = circumference.toFixed(2);
  el.gaugeArc.style.strokeDashoffset = offset.toFixed(2);
  el.scoreValue.textContent = String(score);

  el.reportPropertyTitle.textContent = report.propertyName || "Property Analysis";
  el.sentimentBadge.className = `sentiment-badge ${tier.cssClass}`;
  el.sentimentBadge.textContent = `${tier.emoji} ${a.overall_sentiment || tier.label}`;
  el.reportPlatformTag.textContent = formatPlatformLabel(report.platform);
  el.reportTimestamp.textContent = `Analyzed ${new Date(report.createdAt).toLocaleString()}`;

  const stats = computeReviewStats(report.reviews || []);
  el.kpiReviews.textContent = String(report.meta?.analyzedCount ?? stats.count);
  el.kpiAvgRating.textContent = stats.avgRating !== null ? String(stats.avgRating) : "N/A";
  el.kpiIssues.textContent = String((a.critical_issues || []).length);

  if (Array.isArray(a.languages_detected) && a.languages_detected.length > 0) {
    el.languageNotice.textContent = `Languages analyzed: ${a.languages_detected.join(", ")} → summarized in ${report.meta?.outputLanguage || "English"}`;
    el.languageNotice.classList.remove("hidden");
  } else {
    el.languageNotice.classList.add("hidden");
  }

  if (report.meta?.truncatedCount > 0) {
    el.truncationNotice.textContent = `Context protection active: ${report.meta.truncatedCount} overflow review(s) trimmed to stay within model limits.`;
    el.truncationNotice.classList.remove("hidden");
  } else {
    el.truncationNotice.classList.add("hidden");
  }

  renderRatingDistribution(stats);
  renderPraises(a.top_praises || []);
  state.severityFilter = "All";
  updateFilterPillActiveState();
  renderCriticalIssues(a.critical_issues || []);
  renderChecklist(report);

  el.staffPerformanceText.textContent = a.staff_performance || "No staff feedback mentioned.";
  el.modelMetaTag.textContent = report.meta?.model ? `${report.meta.provider} · ${report.meta.model}` : "";
}

function renderRatingDistribution(stats) {
  if (!stats || stats.ratedCount === 0) {
    el.ratingDistChart.classList.add("hidden");
    return;
  }
  const rows = [
    { label: "9–10", count: stats.buckets["9-10"], cls: "high" },
    { label: "7–8", count: stats.buckets["7-8"], cls: "mid" },
    { label: "5–6", count: stats.buckets["5-6"], cls: "warn" },
    { label: "1–4", count: stats.buckets["1-4"], cls: "low" },
  ];
  el.ratingDistChart.classList.remove("hidden");
  el.ratingDistChart.innerHTML = rows
    .map((r) => {
      const pct = Math.round((r.count / stats.ratedCount) * 100);
      return `
        <div class="dist-row">
          <span class="muted">${r.label}</span>
          <div class="dist-bar-bg"><div class="dist-bar-fill ${r.cls}" style="width:${pct}%;"></div></div>
          <span class="muted" style="text-align:right;">${r.count}</span>
        </div>
      `;
    })
    .join("");
}

function renderPraises(praises) {
  if (!praises.length) {
    el.praisesContainer.innerHTML = `<span class="muted">No specific highlights extracted.</span>`;
    return;
  }
  el.praisesContainer.innerHTML = praises
    .map((p) => `<span class="praise-tag">✓ ${escapeHtml(p)}</span>`)
    .join("");
}

function updateFilterPillActiveState() {
  for (const btn of el.severityFilters.querySelectorAll(".filter-pill")) {
    btn.classList.toggle("active", btn.dataset.sev === state.severityFilter);
  }
}

function renderCriticalIssues(issues) {
  const filtered =
    state.severityFilter === "All"
      ? issues
      : issues.filter((i) => i.severity === state.severityFilter);

  if (!filtered.length) {
    el.issuesContainer.innerHTML = `<div class="muted">No ${state.severityFilter === "All" ? "" : state.severityFilter.toLowerCase() + " "}critical issues reported.</div>`;
    return;
  }

  el.issuesContainer.innerHTML = filtered
    .map(
      (item) => `
      <div class="issue-item sev-${escapeHtml(item.severity)}">
        <div class="issue-top">
          <span class="issue-name">${escapeHtml(item.issue)}</span>
          <span class="sev-badge ${escapeHtml(item.severity)}">${escapeHtml(item.severity)}</span>
        </div>
        <div class="issue-meta">
          <span>🔁 ${escapeHtml(item.frequency)} mention${item.frequency === 1 ? "" : "s"}</span>
          <span>🛏 ${escapeHtml(item.room_affected)}</span>
        </div>
      </div>
    `
    )
    .join("");
}

function getAllActionItems(report) {
  const aiItems = report?.analysis?.operational_action_items || [];
  const customItems = report?.checklistState?.customItems || [];
  return [...aiItems, ...customItems];
}

function renderChecklist(report) {
  const items = getAllActionItems(report);
  const checkedSet = new Set(report?.checklistState?.checked || []);
  const doneCount = items.filter((_t, idx) => checkedSet.has(idx)).length;
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;

  el.checklistCounter.textContent = `${doneCount} / ${items.length}`;
  el.checklistProgressBar.style.width = `${pct}%`;

  if (!items.length) {
    el.checklistContainer.innerHTML = `<li class="muted">No operational action items yet. Add one below.</li>`;
    return;
  }

  el.checklistContainer.innerHTML = items
    .map((task, idx) => {
      const checked = checkedSet.has(idx);
      return `
        <li>
          <label class="checklist-item ${checked ? "checked" : ""}">
            <input type="checkbox" data-idx="${idx}" ${checked ? "checked" : ""} />
            <span>${escapeHtml(task)}</span>
          </label>
        </li>
      `;
    })
    .join("");
}

async function persistChecklistChange(checkedArray, customItems) {
  if (!state.currentReport) return;
  state.currentReport.checklistState = {
    checked: checkedArray,
    customItems,
  };
  renderChecklist(state.currentReport);

  const res = await sendRuntimeMessage({
    action: ACTIONS.UPDATE_CHECKLIST,
    reportId: state.currentReport.id,
    checked: checkedArray,
    customItems,
  });
  if (res?.ok && res.report) {
    state.currentReport = res.report;
    await refreshReports();
  }
}

/* ------------------------------------------------------------------
 * History View
 * ------------------------------------------------------------------ */
function toggleHistoryView(show) {
  state.showingHistory = show;
  el.analyzerView.classList.toggle("hidden", show);
  el.historyView.classList.toggle("hidden", !show);
  el.btnHistory.classList.toggle("active", show);
  if (show) renderHistoryList();
}

function renderHistoryList() {
  if (!state.reports.length) {
    el.historyList.innerHTML = `<div class="empty-state"><p>No saved reports yet. Run an analysis to save it automatically.</p></div>`;
    return;
  }

  el.historyList.innerHTML = state.reports
    .map((rep) => {
      const score = rep.analysis?.sentiment_score ?? "--";
      const tier = getSentimentTier(score);
      const count = rep.meta?.analyzedCount ?? rep.reviews?.length ?? 0;
      return `
        <div class="history-item">
          <div class="history-info" data-open-id="${escapeHtml(rep.id)}">
            <div class="history-title">${escapeHtml(rep.propertyName || "Property")}</div>
            <div class="history-sub">
              ${tier.emoji} ${escapeHtml(score)}/100 · ${escapeHtml(formatPlatformLabel(rep.platform))} · ${count} reviews · ${new Date(rep.createdAt).toLocaleDateString()}
            </div>
          </div>
          <button class="btn btn-secondary btn-sm" data-delete-id="${escapeHtml(rep.id)}" type="button" title="Delete report">✕</button>
        </div>
      `;
    })
    .join("");
}

/* ------------------------------------------------------------------
 * Export Actions (CSV, PDF, Markdown)
 * ------------------------------------------------------------------ */
function handleExportCsv() {
  if (!state.currentReport) return;
  const csv = buildReportCsv(state.currentReport);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slugifyFilename(state.currentReport.propertyName)}-hostinsight.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("CSV report downloaded!");
}

function handleExportPdf() {
  if (!state.currentReport) return;
  const reportUrl = chrome.runtime.getURL(`report.html?id=${encodeURIComponent(state.currentReport.id)}`);
  chrome.tabs.create({ url: reportUrl });
}

async function handleCopyMarkdown() {
  if (!state.currentReport) return;
  const md = buildReportMarkdown(state.currentReport);
  try {
    await navigator.clipboard.writeText(md);
    showToast("Markdown summary copied!");
  } catch {
    showError("Unable to copy to clipboard. Use CSV or PDF export instead.");
  }
}

/* ------------------------------------------------------------------
 * Event Listeners & Initialization
 * ------------------------------------------------------------------ */
el.btnSettings.addEventListener("click", () => chrome.runtime.openOptionsPage());
el.btnQuickSettings.addEventListener("click", () => chrome.runtime.openOptionsPage());
el.btnDismissError.addEventListener("click", hideError);

el.btnHistory.addEventListener("click", () => toggleHistoryView(!state.showingHistory));
el.btnCloseHistory.addEventListener("click", () => toggleHistoryView(false));
el.btnClearHistory.addEventListener("click", async () => {
  await sendRuntimeMessage({ action: ACTIONS.CLEAR_REPORTS });
  await refreshReports();
  showToast("History cleared.");
});

el.historyList.addEventListener("click", async (evt) => {
  const delBtn = evt.target.closest("[data-delete-id]");
  if (delBtn) {
    await sendRuntimeMessage({ action: ACTIONS.DELETE_REPORT, reportId: delBtn.dataset.deleteId });
    await refreshReports();
    showToast("Report deleted.");
    return;
  }
  const openTarget = evt.target.closest("[data-open-id]");
  if (openTarget) {
    const found = state.reports.find((r) => r.id === openTarget.dataset.openId);
    if (found) {
      state.currentReport = found;
      state.activeWorkspaceTab = "insights";
      renderReport(found);
      renderRepliesWorkspace();
      toggleHistoryView(false);
    }
  }
});

el.modeCurrent.addEventListener("click", () => setScrapeMode("current"));
el.modeMulti.addEventListener("click", () => setScrapeMode("multipage"));
el.maxPagesSelect.addEventListener("change", () => {
  state.maxPages = Number(el.maxPagesSelect.value) || 5;
});

el.btnExtractAnalyze.addEventListener("click", handleExtractAndAnalyze);
el.btnCollectOnly.addEventListener("click", handleCollectOnly);
el.btnAnalyzeCollected.addEventListener("click", handleAnalyzeCollected);
el.btnStopScrape.addEventListener("click", handleStopScrape);

el.btnTogglePreview.addEventListener("click", () => {
  state.previewExpanded = !state.previewExpanded;
  el.reviewPreviewList.classList.toggle("hidden", !state.previewExpanded);
  el.btnTogglePreview.textContent = state.previewExpanded ? "Hide" : "Show";
});

el.btnLoadCached.addEventListener("click", () => {
  const id = el.btnLoadCached.dataset.reportId;
  const cached = state.reports.find((r) => r.id === id);
  if (cached) {
    state.currentReport = cached;
    state.activeWorkspaceTab = "insights";
    renderReport(cached);
    renderRepliesWorkspace();
    el.cacheHint.classList.add("hidden");
    showToast("Loaded cached report.");
  }
});

el.severityFilters.addEventListener("click", (evt) => {
  const pill = evt.target.closest(".filter-pill");
  if (!pill || !state.currentReport) return;
  state.severityFilter = pill.dataset.sev || "All";
  updateFilterPillActiveState();
  renderCriticalIssues(state.currentReport.analysis?.critical_issues || []);
});

el.checklistContainer.addEventListener("change", (evt) => {
  const checkbox = evt.target.closest('input[type="checkbox"]');
  if (!checkbox || !state.currentReport) return;
  const idx = Number(checkbox.dataset.idx);
  const checkedSet = new Set(state.currentReport.checklistState?.checked || []);
  if (checkbox.checked) checkedSet.add(idx);
  else checkedSet.delete(idx);
  persistChecklistChange(
    Array.from(checkedSet).sort((a, b) => a - b),
    state.currentReport.checklistState?.customItems || []
  );
});

el.addTaskForm.addEventListener("submit", (evt) => {
  evt.preventDefault();
  if (!state.currentReport) return;
  const task = el.customTaskInput.value.trim();
  if (!task) return;
  const customItems = [...(state.currentReport.checklistState?.customItems || []), task];
  const checked = state.currentReport.checklistState?.checked || [];
  el.customTaskInput.value = "";
  persistChecklistChange(checked, customItems);
  showToast("Task added to checklist.");
});

el.btnExportCsv.addEventListener("click", handleExportCsv);
el.btnExportPdf.addEventListener("click", handleExportPdf);
el.btnCopyMd.addEventListener("click", handleCopyMarkdown);

// Workspace tabs & Review Reply Studio listeners
el.tabInsights.addEventListener("click", () => setWorkspaceTab("insights"));
el.tabReplies.addEventListener("click", () => setWorkspaceTab("replies"));
el.btnDraftAllReplies.addEventListener("click", handleDraftAllReplies);
el.btnCopyAllReplies.addEventListener("click", handleCopyAllReplies);

el.replyFilterPills.addEventListener("click", (evt) => {
  const pill = evt.target.closest(".filter-pill");
  if (!pill) return;
  state.replyFilter = pill.dataset.rfilter || "all";
  for (const btn of el.replyFilterPills.querySelectorAll(".filter-pill")) {
    btn.classList.toggle("active", btn.dataset.rfilter === state.replyFilter);
  }
  renderRepliesWorkspace();
});

let replyEditTimers = new Map();
el.replyCardsContainer.addEventListener("input", (evt) => {
  const textarea = evt.target.closest("[data-reply-textarea]");
  if (!textarea) return;
  const idx = Number(textarea.dataset.replyTextarea);
  const text = textarea.value;
  const counterEl = el.replyCardsContainer.querySelector(`[data-char-count="${idx}"]`);
  if (counterEl) counterEl.textContent = `${text.length} chars`;

  if (replyEditTimers.has(idx)) clearTimeout(replyEditTimers.get(idx));
  replyEditTimers.set(
    idx,
    setTimeout(() => {
      saveReplyEntry(idx, { text }).catch(() => {});
    }, 450)
  );
});

el.replyCardsContainer.addEventListener("click", async (evt) => {
  const draftBtn = evt.target.closest("[data-draft-reply]");
  if (draftBtn) {
    await handleDraftSingleReply(Number(draftBtn.dataset.draftReply));
    return;
  }

  const manualBtn = evt.target.closest("[data-manual-reply]");
  if (manualBtn) {
    const idx = Number(manualBtn.dataset.manualReply);
    await saveReplyEntry(idx, { text: "", status: "draft" });
    renderRepliesWorkspace();
    const ta = el.replyCardsContainer.querySelector(`[data-reply-textarea="${idx}"]`);
    ta?.focus();
    return;
  }

  const copyBtn = evt.target.closest("[data-copy-reply]");
  if (copyBtn) {
    const idx = Number(copyBtn.dataset.copyReply);
    const ta = el.replyCardsContainer.querySelector(`[data-reply-textarea="${idx}"]`);
    const text = ta ? ta.value.trim() : getActiveReviewsSource().replies[String(idx)]?.text?.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const currentStatus = getActiveReviewsSource().replies[String(idx)]?.status;
      await saveReplyEntry(idx, {
        text,
        status: currentStatus === "replied" ? "replied" : "copied",
      });
      renderRepliesWorkspace();
      showToast("Reply copied to clipboard!");
    } catch {
      showError("Unable to copy to clipboard.");
    }
    return;
  }

  const fillBtn = evt.target.closest("[data-fill-reply]");
  if (fillBtn) {
    const idx = Number(fillBtn.dataset.fillReply);
    const ta = el.replyCardsContainer.querySelector(`[data-reply-textarea="${idx}"]`);
    if (ta) {
      await saveReplyEntry(idx, { text: ta.value });
    }
    await handleFillReplyOnPage(idx);
    return;
  }

  const toggleRepliedBtn = evt.target.closest("[data-toggle-replied]");
  if (toggleRepliedBtn) {
    const idx = Number(toggleRepliedBtn.dataset.toggleReplied);
    const currentStatus = getActiveReviewsSource().replies[String(idx)]?.status;
    await saveReplyEntry(idx, {
      status: currentStatus === "replied" ? "draft" : "replied",
    });
    renderRepliesWorkspace();
    showToast(currentStatus === "replied" ? "Marked as draft." : "Marked as replied!");
  }
});

// Live multi-page scrape progress listener
chrome.runtime.onMessage.addListener((message) => {
  if (message?.action === ACTIONS.SCRAPE_PROGRESS && state.busy) {
    if (message.status) el.progressText.textContent = message.status;
    if (typeof message.collectedCount === "number") {
      el.progressCount.textContent = String(message.collectedCount);
    }
  }
});

// React to tab navigation or storage changes (e.g. user saved API key in Options tab)
chrome.tabs?.onActivated?.addListener(() => {
  refreshActiveTabStatus().catch(() => {});
});
chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.status === "complete")) {
    refreshActiveTabStatus().catch(() => {});
  }
});
chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === "sync") {
    refreshSettings().catch(() => {});
  }
});

async function init() {
  // Populate Reply Tone dropdown once
  el.replyToneSelect.innerHTML = REPLY_TONES.map(
    (t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.label)}</option>`
  ).join("");

  await Promise.all([refreshSettings(), refreshReports()]);
  await refreshActiveTabStatus();
}

init().catch((err) => showError(err?.message || "Failed to initialize HostInsight."));
