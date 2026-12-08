import { ACTIONS, getSentimentTier } from "./src/shared/constants.js";
import {
  buildReportCsv,
  computeReviewStats,
  escapeHtml,
  slugifyFilename,
} from "./src/shared/exporters.js";

let activeReport = null;

const el = {
  loadingMsg: document.getElementById("loadingMsg"),
  reportBody: document.getElementById("reportBody"),
  btnPrintPdf: document.getElementById("btnPrintPdf"),
  btnDownloadCsv: document.getElementById("btnDownloadCsv"),
};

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

function renderPrintableReport(report) {
  const a = report.analysis || {};
  const score = Math.max(1, Math.min(100, Number(a.sentiment_score) || 50));
  const tier = getSentimentTier(score);
  const stats = computeReviewStats(report.reviews || []);
  const checkedSet = new Set(report.checklistState?.checked || []);
  const allActions = [
    ...(a.operational_action_items || []),
    ...(report.checklistState?.customItems || []),
  ];

  document.title = `${report.propertyName || "Property"} — HostInsight Report`;

  const issuesRows = (a.critical_issues || []).length
    ? a.critical_issues
        .map(
          (item) => `
        <tr>
          <td><strong>${escapeHtml(item.issue)}</strong></td>
          <td><span class="sev-badge ${escapeHtml(item.severity)}">${escapeHtml(item.severity)}</span></td>
          <td>${escapeHtml(item.frequency)}</td>
          <td>${escapeHtml(item.room_affected)}</td>
        </tr>
      `
        )
        .join("")
    : `<tr><td colspan="4" class="muted">No critical issues reported.</td></tr>`;

  const actionRows = allActions.length
    ? allActions
        .map(
          (task, idx) => `
        <tr>
          <td style="width:90px;">${checkedSet.has(idx) ? "☑ Done" : "☐ Pending"}</td>
          <td>${escapeHtml(task)}</td>
        </tr>
      `
        )
        .join("")
    : `<tr><td colspan="2" class="muted">No operational action items listed.</td></tr>`;

  const praisesHtml = (a.top_praises || []).length
    ? a.top_praises.map((p) => `<span class="praise-tag">✓ ${escapeHtml(p)}</span>`).join("")
    : `<span class="muted">No top praises extracted.</span>`;

  el.reportBody.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:16px; border-bottom:2px solid var(--border); padding-bottom:16px; margin-bottom:20px;">
      <div>
        <div class="muted" style="text-transform:uppercase; font-weight:700; letter-spacing:0.05em;">HostInsight Hospitality Operations Report</div>
        <h1 style="margin:4px 0 6px; font-size:24px;">${escapeHtml(report.propertyName || "Property Analysis")}</h1>
        <div class="muted">
          Platform: <strong>${escapeHtml(report.platform || "Unknown")}</strong> ·
          Generated: <strong>${escapeHtml(new Date(report.createdAt).toLocaleString())}</strong> ·
          Model: <strong>${escapeHtml(report.meta?.model || "AI")}</strong>
        </div>
        ${report.url ? `<div class="muted" style="word-break:break-all; margin-top:4px;">${escapeHtml(report.url)}</div>` : ""}
      </div>
      <div style="text-align:right; flex-shrink:0;">
        <div style="font-size:34px; font-weight:800; line-height:1;">${score}<span style="font-size:15px; color:var(--text-soft);">/100</span></div>
        <div class="sentiment-badge ${tier.cssClass}" style="margin-top:6px;">${tier.emoji} ${escapeHtml(a.overall_sentiment || tier.label)}</div>
      </div>
    </div>

    <div class="kpi-grid" style="margin-bottom:20px;">
      <div class="kpi-box">
        <div class="kpi-value">${escapeHtml(report.meta?.analyzedCount ?? stats.count)}</div>
        <div class="kpi-label">Reviews Analyzed</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-value">${stats.avgRating !== null ? escapeHtml(stats.avgRating) : "N/A"}</div>
        <div class="kpi-label">Average Rating (/10)</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-value">${escapeHtml((a.critical_issues || []).length)}</div>
        <div class="kpi-label">Critical Issues Identified</div>
      </div>
    </div>

    <section style="margin-bottom:22px;">
      <h2 style="font-size:16px; margin:0 0 8px;">Critical Issues (Maintenance &amp; Operations)</h2>
      <table class="report-table">
        <thead>
          <tr>
            <th>Issue</th>
            <th>Severity</th>
            <th>Frequency</th>
            <th>Room Affected</th>
          </tr>
        </thead>
        <tbody>${issuesRows}</tbody>
      </table>
    </section>

    <section style="margin-bottom:22px;">
      <h2 style="font-size:16px; margin:0 0 8px;">Operational Action Checklist</h2>
      <table class="report-table">
        <thead>
          <tr>
            <th>Status</th>
            <th>Action Item</th>
          </tr>
        </thead>
        <tbody>${actionRows}</tbody>
      </table>
    </section>

    <section style="margin-bottom:22px;">
      <h2 style="font-size:16px; margin:0 0 8px;">Top Guest Praises</h2>
      <div class="praise-list">${praisesHtml}</div>
    </section>

    <section>
      <h2 style="font-size:16px; margin:0 0 8px;">Staff &amp; Host Performance</h2>
      <p class="staff-text">${escapeHtml(a.staff_performance || "No staff feedback mentioned.")}</p>
    </section>
  `;

  el.loadingMsg.classList.add("hidden");
  el.reportBody.classList.remove("hidden");
}

el.btnPrintPdf.addEventListener("click", () => window.print());

el.btnDownloadCsv.addEventListener("click", () => {
  if (!activeReport) return;
  const csv = buildReportCsv(activeReport);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slugifyFilename(activeReport.propertyName)}-hostinsight.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function init() {
  const params = new URLSearchParams(window.location.search);
  const reportId = params.get("id");
  if (!reportId) {
    el.loadingMsg.textContent = "Missing report ID in URL.";
    return;
  }

  const res = await sendRuntimeMessage({ action: ACTIONS.GET_REPORT_BY_ID, reportId });
  if (!res?.ok || !res.report) {
    el.loadingMsg.textContent = res?.error || "Could not load report from storage.";
    return;
  }

  activeReport = res.report;
  renderPrintableReport(activeReport);
}

init().catch((err) => {
  el.loadingMsg.textContent = err?.message || "Failed to render printable report.";
});
