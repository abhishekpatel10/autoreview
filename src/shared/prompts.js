import { CONTEXT_CHAR_LIMITS, MAX_SINGLE_REVIEW_CHARS, PROVIDERS } from "./constants.js";

/**
 * Strip HTML tags, control characters, and redundant whitespace.
 */
export function cleanText(value, maxLen = MAX_SINGLE_REVIEW_CHARS) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen - 1).trimEnd() + "…";
}

/**
 * Build a deduplication fingerprint for a review.
 */
export function reviewFingerprint(review) {
  const parts = [
    (review.author || "").toLowerCase().trim(),
    (review.date || "").toLowerCase().trim(),
    String(review.rating ?? ""),
    (review.positiveText || "").toLowerCase().trim().slice(0, 120),
    (review.negativeText || "").toLowerCase().trim().slice(0, 120),
    (review.text || "").toLowerCase().trim().slice(0, 120),
  ];
  return parts.join("|");
}

/**
 * Phase 6: Context Window Protection.
 * Strips unnecessary CSS/metadata, deduplicates reviews, and enforces the provider's character budget.
 * Only sends compact fields: date, rating, roomType, positiveText, negativeText (or text).
 */
export function prepareReviewsForLLM(rawReviews, provider = PROVIDERS.GEMINI) {
  const budget = CONTEXT_CHAR_LIMITS[provider] || CONTEXT_CHAR_LIMITS[PROVIDERS.NVIDIA];
  const seen = new Set();
  const compact = [];

  for (const r of Array.isArray(rawReviews) ? rawReviews : []) {
    if (!r || typeof r !== "object") continue;

    const positiveText = cleanText(r.positiveText || "");
    const negativeText = cleanText(r.negativeText || "");
    const fallbackText = cleanText(r.text || r.title || "");

    if (!positiveText && !negativeText && !fallbackText && r.rating == null) {
      continue;
    }

    const fp = reviewFingerprint({
      author: r.author,
      date: r.date,
      rating: r.rating,
      positiveText,
      negativeText,
      text: fallbackText,
    });
    if (seen.has(fp)) continue;
    seen.add(fp);

    const entry = {};
    if (r.date) entry.date = cleanText(String(r.date), 60);
    if (r.rating !== null && r.rating !== undefined && r.rating !== "") {
      const num = Number(r.rating);
      if (Number.isFinite(num)) entry.rating = Math.round(num * 10) / 10;
    }
    if (r.roomType) entry.room = cleanText(String(r.roomType), 80);
    if (positiveText) entry.pos = positiveText;
    if (negativeText) entry.neg = negativeText;
    if (!positiveText && !negativeText && fallbackText) entry.text = fallbackText;

    compact.push(entry);
  }

  // Enforce character budget while preserving full review entries
  const selected = [];
  let charCount = 2; // opening & closing array brackets
  for (const item of compact) {
    const serialized = JSON.stringify(item);
    if (charCount + serialized.length + 1 > budget) {
      break;
    }
    selected.push(item);
    charCount += serialized.length + 1;
  }

  return {
    payload: selected,
    totalUnique: compact.length,
    includedCount: selected.length,
    truncatedCount: Math.max(0, compact.length - selected.length),
    estimatedChars: charCount,
  };
}

/**
 * Phase 3 & Phase 6: Build the Hospitality Operations Analyst System Prompt.
 */
export function buildSystemPrompt(outputLanguage = "English") {
  const targetLang = cleanText(outputLanguage || "English", 40) || "English";

  return [
    "You are an expert Hospitality Operations Analyst. Analyze the provided property guest reviews.",
    "Extract common patterns, recurring maintenance/service defects, guest praise, and staff feedback to provide actionable insights for the property manager.",
    "",
    "IMPORTANT LANGUAGE RULE:",
    `Reviews may be written in any language (Spanish, French, German, Italian, Arabic, Japanese, etc.). Translate non-${targetLang} reviews automatically and write your entire analysis strictly in ${targetLang}.`,
    "",
    "SCORING GUIDELINES:",
    "- sentiment_score must be an integer from 1 to 100 reflecting overall guest satisfaction (accounting for both numeric ratings and written complaints).",
    '- overall_sentiment must be strictly one of: "Positive" (typically > 80), "Mixed" (typically 50-80), or "Negative" (typically < 50).',
    '- critical_issues severity must be strictly one of: "High", "Medium", or "Low". Order critical_issues from highest severity and frequency to lowest.',
    "- frequency must be an integer count of reviews mentioning that issue (minimum 1).",
    '- room_affected should name the specific room type mentioned in reviews (e.g., "Deluxe Suite") or "General / Multiple Rooms" if unspecified.',
    "- operational_action_items must be concrete, immediately actionable tasks for housekeeping, maintenance, or management teams.",
    "- Never fabricate reviews or counts that are not supported by the input.",
    "",
    "Output your response strictly as a single valid JSON object matching this exact schema (no markdown fences, no commentary):",
    "{",
    '  "overall_sentiment": "Positive" | "Mixed" | "Negative",',
    '  "sentiment_score": 1-100,',
    '  "top_praises": ["Feature 1", "Feature 2"],',
    '  "critical_issues": [',
    '    {"issue": "AC Noise", "frequency": 4, "severity": "High", "room_affected": "Deluxe Suite"}',
    "  ],",
    '  "operational_action_items": [',
    '    "Call technician for AC maintenance in Deluxe rooms",',
    '    "Improve Wi-Fi signal on second floor"',
    "  ],",
    '  "staff_performance": "Summary of mentions regarding host/cleaners/staff",',
    '  "languages_detected": ["English", "Spanish"]',
    "}",
  ].join("\n");
}

/**
 * Build the compact user prompt containing property context and stripped review JSON.
 */
export function buildUserPrompt(preparedReviews, meta = {}) {
  const headerLines = [];
  if (meta.propertyName) headerLines.push(`Property: ${cleanText(meta.propertyName, 140)}`);
  if (meta.platform) headerLines.push(`Platform: ${cleanText(meta.platform, 40)}`);
  headerLines.push(`Reviews Provided: ${preparedReviews.includedCount}`);
  if (preparedReviews.truncatedCount > 0) {
    headerLines.push(`Note: ${preparedReviews.truncatedCount} older/overflow reviews were omitted to fit context window.`);
  }
  headerLines.push("");
  headerLines.push("Guest Reviews JSON (fields: date, rating out of 10 or 5, room, pos=positive, neg=negative, text=general):");
  headerLines.push(JSON.stringify(preparedReviews.payload));

  return headerLines.join("\n");
}

/**
 * Extract and parse a JSON object from an LLM text response (handles accidental markdown code fences).
 */
export function parseJsonFromLLMText(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("The AI model returned an empty response.");
  }

  let candidate = rawText.trim();

  // Strip ```json ... ``` or ``` ... ``` wrappers if present
  const fenceMatch = candidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidate = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(candidate);
  } catch {
    // Attempt to locate outermost JSON object braces
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const sliced = candidate.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(sliced);
      } catch (innerErr) {
        throw new Error(`AI returned malformed JSON: ${innerErr.message}`);
      }
    }
    throw new Error("AI response did not contain a valid JSON object.");
  }
}

/**
 * Normalize and validate the parsed AI analysis object against the expected schema.
 */
export function normalizeAnalysisResult(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI response JSON must be an object.");
  }

  // Score: clamp integer 1..100
  let score = Math.round(Number(parsed.sentiment_score));
  if (!Number.isFinite(score)) {
    score = 50;
  }
  score = Math.max(1, Math.min(100, score));

  // Overall sentiment
  const rawSentiment = String(parsed.overall_sentiment || "").trim().toLowerCase();
  let overallSentiment;
  if (rawSentiment === "positive") overallSentiment = "Positive";
  else if (rawSentiment === "negative") overallSentiment = "Negative";
  else if (rawSentiment === "mixed" || rawSentiment === "neutral") overallSentiment = "Mixed";
  else overallSentiment = score > 80 ? "Positive" : score >= 50 ? "Mixed" : "Negative";

  // Top praises
  const topPraises = Array.isArray(parsed.top_praises)
    ? parsed.top_praises
        .map((item) => cleanText(typeof item === "string" ? item : String(item ?? ""), 240))
        .filter(Boolean)
    : [];

  // Critical issues
  const severityRank = { High: 3, Medium: 2, Low: 1 };
  const criticalIssues = Array.isArray(parsed.critical_issues)
    ? parsed.critical_issues
        .filter((item) => item && typeof item === "object")
        .map((item) => {
          const sevRaw = String(item.severity || "Medium").trim().toLowerCase();
          const severity =
            sevRaw === "high" || sevRaw === "critical"
              ? "High"
              : sevRaw === "low"
                ? "Low"
                : "Medium";
          const freqNum = Math.round(Number(item.frequency));
          return {
            issue: cleanText(String(item.issue || "Unspecified issue"), 200),
            frequency: Number.isFinite(freqNum) && freqNum > 0 ? freqNum : 1,
            severity,
            room_affected: cleanText(
              String(item.room_affected || "General / Multiple Rooms"),
              120
            ) || "General / Multiple Rooms",
          };
        })
        .filter((item) => item.issue.length > 0)
        .sort((a, b) => {
          const rankDiff = (severityRank[b.severity] || 0) - (severityRank[a.severity] || 0);
          return rankDiff !== 0 ? rankDiff : b.frequency - a.frequency;
        })
    : [];

  // Operational action items
  const operationalActionItems = Array.isArray(parsed.operational_action_items)
    ? parsed.operational_action_items
        .map((item) => {
          if (typeof item === "string") return cleanText(item, 320);
          if (item && typeof item === "object" && item.task) return cleanText(String(item.task), 320);
          return cleanText(String(item ?? ""), 320);
        })
        .filter(Boolean)
    : [];

  // Staff performance
  const staffPerformance =
    cleanText(String(parsed.staff_performance || ""), 1200) ||
    "No specific feedback regarding staff, hosts, or housekeeping was highlighted in these reviews.";

  // Languages detected (optional enhancement)
  const languagesDetected = Array.isArray(parsed.languages_detected)
    ? parsed.languages_detected
        .map((lang) => cleanText(String(lang ?? ""), 40))
        .filter(Boolean)
    : [];

  return {
    overall_sentiment: overallSentiment,
    sentiment_score: score,
    top_praises: topPraises,
    critical_issues: criticalIssues,
    operational_action_items: operationalActionItems,
    staff_performance: staffPerformance,
    languages_detected: languagesDetected,
  };
}

const TONE_DESCRIPTIONS = {
  warm_professional: "warm, appreciative, and polished hospitality tone",
  friendly_personal: "friendly, personable, and genuine boutique-host tone",
  formal_executive: "formal, refined, luxury-hotel general manager tone",
  empathetic_recovery: "deeply empathetic, accountable, service-recovery tone",
};

/**
 * Build system prompt for generating personalized guest review replies.
 */
export function buildReplySystemPrompt({
  tone = "warm_professional",
  replyLanguage = "auto",
  signature = "",
  propertyName = "",
  isBatch = false,
} = {}) {
  const toneDesc = TONE_DESCRIPTIONS[tone] || TONE_DESCRIPTIONS.warm_professional;
  const cleanProp = cleanText(propertyName, 120);
  const cleanSig = cleanText(signature, 120);
  const langRule =
    !replyLanguage || replyLanguage === "auto"
      ? "Write each reply in the exact same language as the guest's review. If the review has no text (rating only), write in English."
      : `Write every reply strictly in ${cleanText(replyLanguage, 40)}.`;

  const schemaBlock = isBatch
    ? [
        "Output strictly as a single valid JSON object matching this exact schema (no markdown fences):",
        "{",
        '  "replies": [',
        '    {"index": 0, "reply": "Personalized reply text here", "detected_language": "English"}',
        "  ]",
        "}",
      ]
    : [
        "Output strictly as a single valid JSON object matching this exact schema (no markdown fences):",
        "{",
        '  "reply": "Personalized reply text here",',
        '  "detected_language": "English"',
        "}",
      ];

  return [
    "You are an expert Hospitality Guest Relations Manager writing public owner responses to guest reviews.",
    cleanProp ? `Property Name: ${cleanProp}` : "",
    `Tone: Use a ${toneDesc}.`,
    `Language Rule: ${langRule}`,
    "Guidelines:",
    "- Address the guest by their first name if provided (skip generic names like 'Guest' or 'Google Reviewer').",
    "- Reference specific positive points the guest mentioned so the response feels authentic, not templated.",
    "- If the guest reported problems or gave a low rating, acknowledge the specific issue sincerely without being defensive, and state that the team is looking into or addressing it.",
    "- Keep responses concise and natural (2-4 sentences for positive reviews; 3-5 sentences for mixed/negative reviews).",
    "- Never invent amenities, discounts, or refund promises.",
    cleanSig
      ? `- End every reply with this exact sign-off: ${cleanSig}`
      : "- End with a brief, warm closing appropriate for the property.",
    "",
    ...schemaBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Compact review serializer for reply generation.
 */
export function serializeReviewForReply(review, index = 0) {
  const entry = { index };
  if (review?.author) entry.author = cleanText(String(review.author), 80);
  if (review?.date) entry.date = cleanText(String(review.date), 60);
  if (review?.rating !== null && review?.rating !== undefined && review?.rating !== "") {
    const num = Number(review.rating);
    if (Number.isFinite(num)) {
      entry.rating = `${Math.round(num * 10) / 10}/${review.ratingScale || 10}`;
    }
  }
  if (review?.roomType) entry.room = cleanText(String(review.roomType), 80);
  if (review?.positiveText) entry.positive = cleanText(review.positiveText, 1200);
  if (review?.negativeText) entry.negative = cleanText(review.negativeText, 1200);
  if (review?.text) entry.text = cleanText(review.text, 1200);
  return entry;
}

export function buildSingleReplyUserPrompt(review, meta = {}, customInstruction = "") {
  const lines = [];
  if (meta.platform) lines.push(`Platform: ${cleanText(meta.platform, 40)}`);
  if (customInstruction) lines.push(`Host Extra Note: ${cleanText(customInstruction, 300)}`);
  lines.push("Guest Review JSON:");
  lines.push(JSON.stringify(serializeReviewForReply(review, 0)));
  return lines.join("\n");
}

export function buildBatchReplyUserPrompt(reviews, meta = {}, customInstruction = "") {
  const lines = [];
  if (meta.platform) lines.push(`Platform: ${cleanText(meta.platform, 40)}`);
  if (customInstruction) lines.push(`Host Extra Note: ${cleanText(customInstruction, 300)}`);
  lines.push(`Generate one tailored reply for each of the ${reviews.length} reviews below, preserving each review's exact "index":`);
  lines.push(
    JSON.stringify(reviews.map((rev, idx) => serializeReviewForReply(rev, rev.__index ?? idx)))
  );
  return lines.join("\n");
}

export function normalizeSingleReplyResult(parsed) {
  if (!parsed || typeof parsed !== "object") {
    throw new Error("AI reply response must be a JSON object.");
  }
  const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
  if (!reply) {
    throw new Error("AI did not return a reply text.");
  }
  return {
    reply,
    detected_language: cleanText(String(parsed.detected_language || "English"), 40) || "English",
  };
}

export function normalizeBatchRepliesResult(parsed) {
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.replies)) {
    throw new Error("AI batch reply response did not contain a valid replies array.");
  }
  return parsed.replies
    .filter((item) => item && typeof item === "object" && typeof item.reply === "string" && item.reply.trim())
    .map((item, fallbackIdx) => ({
      index: Number.isInteger(Number(item.index)) ? Number(item.index) : fallbackIdx,
      reply: item.reply.trim(),
      detected_language: cleanText(String(item.detected_language || "English"), 40) || "English",
    }));
}
