/**
 * Safe HTML escaping to prevent XSS when rendering scraped text or LLM text into DOM.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * RFC 4180 CSV field escaping + formula injection neutralization for Excel/Sheets safety.
 */
export function csvCell(value) {
  let str = String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/^[=+\-@\t]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Compute average normalized rating & rating distribution from raw reviews.
 */
export function computeReviewStats(reviews = []) {
  const ratings = [];
  const buckets = { "9-10": 0, "7-8": 0, "5-6": 0, "1-4": 0 };

  for (const r of reviews) {
    const num = Number(r?.rating);
    if (!Number.isFinite(num) || num <= 0) continue;
    // Normalize 5-star scales (Airbnb/Google) to 10-point scale for uniform stats if scale === 5
    const normalized = r?.ratingScale === 5 ? Math.min(10, num * 2) : num <= 5 && r?.ratingScale !== 10 ? num * 2 : num;
    ratings.push(normalized);
    if (normalized >= 9) buckets["9-10"] += 1;
    else if (normalized >= 7) buckets["7-8"] += 1;
    else if (normalized >= 5) buckets["5-6"] += 1;
    else buckets["1-4"] += 1;
  }

  const avgRating =
    ratings.length > 0
      ? Math.round((ratings.reduce((sum, v) => sum + v, 0) / ratings.length) * 10) / 10
      : null;

  return {
    count: reviews.length,
    ratedCount: ratings.length,
    avgRating,
    buckets,
  };
}

/**
 * Build a clean, maintenance-team-ready CSV string with UTF-8 BOM.
 */
export function buildReportCsv(report) {
  const analysis = report?.analysis || {};
  const checkedSet = new Set(report?.checklistState?.checked || []);
  const customItems = report?.checklistState?.customItems || [];
  const rows = [];

  rows.push(["HostInsight Hospitality Review Analysis Report"]);
  rows.push(["Property", report?.propertyName || "Unknown Property"]);
  rows.push(["Platform", report?.platform || "Unknown"]);
  rows.push(["Source URL", report?.url || ""]);
  rows.push(["Generated At", report?.createdAt || ""]);
  rows.push(["AI Provider / Model", `${report?.meta?.provider || ""} / ${report?.meta?.model || ""}`]);
  rows.push(["Reviews Analyzed", report?.meta?.analyzedCount ?? report?.reviews?.length ?? 0]);
  rows.push(["Health Score (1-100)", analysis.sentiment_score ?? ""]);
  rows.push(["Overall Sentiment", analysis.overall_sentiment || ""]);
  rows.push(["Staff Performance", analysis.staff_performance || ""]);
  rows.push([]);

  rows.push(["CRITICAL ISSUES"]);
  rows.push(["Issue", "Severity", "Mentions (Frequency)", "Room Affected"]);
  for (const item of analysis.critical_issues || []) {
    rows.push([item.issue, item.severity, item.frequency, item.room_affected]);
  }
  rows.push([]);

  rows.push(["OPERATIONAL ACTION ITEMS"]);
  rows.push(["Status", "Action Item"]);
  const allActionItems = [
    ...(analysis.operational_action_items || []),
    ...customItems,
  ];
  allActionItems.forEach((task, idx) => {
    rows.push([checkedSet.has(idx) ? "Completed" : "Pending", task]);
  });
  rows.push([]);

  rows.push(["TOP PRAISES"]);
  rows.push(["Highlight"]);
  for (const praise of analysis.top_praises || []) {
    rows.push([praise]);
  }

  if (Array.isArray(report?.reviews) && report.reviews.length > 0) {
    const repliesMap = report?.replies || {};
    rows.push([]);
    rows.push(["SCRAPED REVIEWS & REPLIES"]);
    rows.push([
      "Author",
      "Date",
      "Rating",
      "Room Type",
      "Positive Text",
      "Negative Text",
      "General Text",
      "Drafted Reply",
      "Reply Status",
    ]);
    report.reviews.forEach((r, idx) => {
      const rep = repliesMap[String(idx)];
      rows.push([
        r.author || "",
        r.date || "",
        r.rating ?? "",
        r.roomType || "",
        r.positiveText || "",
        r.negativeText || "",
        r.text || "",
        rep?.text || "",
        rep?.status || "",
      ]);
    });
  }

  const csvBody = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  return "\uFEFF" + csvBody;
}

/**
 * Build a Markdown summary for quick copy-paste to Slack/Teams/Email.
 */
export function buildReportMarkdown(report) {
  const a = report?.analysis || {};
  const checkedSet = new Set(report?.checklistState?.checked || []);
  const customItems = report?.checklistState?.customItems || [];
  const allActions = [...(a.operational_action_items || []), ...customItems];

  const lines = [
    `# HostInsight Report: ${report?.propertyName || "Property Review Analysis"}`,
    `- **Platform:** ${report?.platform || "Unknown"}`,
    `- **Health Score:** ${a.sentiment_score ?? "N/A"}/100 (${a.overall_sentiment || "Mixed"})`,
    `- **Reviews Analyzed:** ${report?.meta?.analyzedCount ?? report?.reviews?.length ?? 0}`,
    `- **Date:** ${report?.createdAt ? new Date(report.createdAt).toLocaleString() : ""}`,
    "",
    "## Top Praises",
    ...(a.top_praises?.length ? a.top_praises.map((p) => `- ${p}`) : ["- None highlighted"]),
    "",
    "## Critical Issues",
    ...(a.critical_issues?.length
      ? a.critical_issues.map(
          (i) => `- **[${i.severity}]** ${i.issue} — *${i.frequency} mention(s), Room: ${i.room_affected}*`
        )
      : ["- No critical issues identified"]),
    "",
    "## Operational Action Checklist",
    ...(allActions.length
      ? allActions.map((t, idx) => `- [${checkedSet.has(idx) ? "x" : " "}] ${t}`)
      : ["- No action items"]),
    "",
    "## Staff Performance",
    a.staff_performance || "No staff mentions.",
  ];

  return lines.join("\n");
}

/**
 * Sanitize a property name into a safe filename slug.
 */
export function slugifyFilename(name) {
  return (
    String(name || "hostinsight-report")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "hostinsight-report"
  );
}
