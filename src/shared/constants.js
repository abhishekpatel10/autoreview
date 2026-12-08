export const PROVIDERS = {
  GEMINI: "gemini",
  NVIDIA: "nvidia",
};

export const GEMINI_MODELS = [
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Recommended — Fast, 1M context)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Ultra-fast, lowest cost)" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Balanced speed & reasoning)" },
  { id: "gemini-4-neon", label: "Gemini 4 Neon (High intelligence, 1M context)" },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Frontier reasoning, 1M context)" },
];

export const NVIDIA_MODELS = [
  { id: "meta/llama-3.1-70b-instruct", label: "Llama 3.1 70B Instruct (Recommended)" },
  { id: "meta/llama-3.3-70b-instruct", label: "Llama 3.3 70B Instruct" },
  { id: "meta/llama-3.1-8b-instruct", label: "Llama 3.1 8B Instruct (Fast)" },
  { id: "mistralai/mixtral-8x22b-instruct-v0.1", label: "Mixtral 8x22B Instruct" },
];

export const REPLY_TONES = [
  { id: "warm_professional", label: "Warm & Professional" },
  { id: "friendly_personal", label: "Friendly & Personal" },
  { id: "formal_executive", label: "Formal & Executive" },
  { id: "empathetic_recovery", label: "Empathetic & Apologetic" },
];

export const DEFAULT_SETTINGS = {
  provider: PROVIDERS.GEMINI,
  geminiApiKey: "",
  geminiModel: "gemini-4-hydrogen",
  nvidiaApiKey: "",
  nvidiaModel: "meta/llama-3.1-70b-instruct",
  customModel: "",
  outputLanguage: "English",
  defaultScrapeMode: "current", // "current" | "multipage"
  defaultMaxPages: 5,
  defaultReplyTone: "warm_professional",
  defaultReplyLanguage: "auto", // "auto" (match guest language) or explicit language name
  replySignature: "",
};

// Context-window character budgets (Phase 6: Context Window Protection)
// Roughly 1 token ~= 4 chars; keep generous headroom for system prompt + JSON output.
export const CONTEXT_CHAR_LIMITS = {
  [PROVIDERS.GEMINI]: 600000, // ~150k tokens (safely within 1M token window)
  [PROVIDERS.NVIDIA]: 160000, // ~40k tokens (safely within 128k context window)
};

export const MAX_SINGLE_REVIEW_CHARS = 2000;
export const MAX_SAVED_REPORTS = 30;
export const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

export const ACTIONS = {
  PING: "PING",
  GET_PAGE_INFO: "GET_PAGE_INFO",
  SCRAPE_REVIEWS: "SCRAPE_REVIEWS",
  STOP_SCRAPE: "STOP_SCRAPE",
  SCRAPE_PROGRESS: "SCRAPE_PROGRESS",
  ANALYZE: "ANALYZE",
  GENERATE_REPLY: "GENERATE_REPLY",
  GENERATE_BATCH_REPLIES: "GENERATE_BATCH_REPLIES",
  FILL_REVIEW_REPLY: "FILL_REVIEW_REPLY",
  SAVE_REPORT_REPLIES: "SAVE_REPORT_REPLIES",
  TEST_CONNECTION: "TEST_CONNECTION",
  LIST_MODELS: "LIST_MODELS",
  GET_SETTINGS: "GET_SETTINGS",
  SAVE_SETTINGS: "SAVE_SETTINGS",
  GET_REPORTS: "GET_REPORTS",
  GET_REPORT_BY_ID: "GET_REPORT_BY_ID",
  UPDATE_CHECKLIST: "UPDATE_CHECKLIST",
  DELETE_REPORT: "DELETE_REPORT",
  CLEAR_REPORTS: "CLEAR_REPORTS",
};

export const STORAGE_KEYS = {
  SETTINGS: "hostinsight_settings",
  REPORTS: "hostinsight_reports",
};

export const SUPPORTED_PLATFORMS = [
  { id: "booking", name: "Booking.com", hostPattern: /(^|\.)booking\.com$/i },
  { id: "airbnb", name: "Airbnb", hostPattern: /(^|\.)airbnb\.[a-z.]+$/i },
  { id: "google", name: "Google Reviews", hostPattern: /(^|\.)google\.[a-z.]+$/i },
];

export function detectPlatformFromUrl(urlString) {
  if (!urlString) {
    return { id: "unknown", name: "Unsupported Page", supported: false };
  }
  try {
    const parsed = new URL(urlString);
    if (!/^https?:$/i.test(parsed.protocol)) {
      return { id: "unknown", name: "Browser Page", supported: false };
    }
    if (/(^|\.)booking\.com$/i.test(parsed.hostname)) {
      return { id: "booking", name: "Booking.com", supported: true };
    }
    if (/(^|\.)airbnb\.[a-z.]+$/i.test(parsed.hostname)) {
      return { id: "airbnb", name: "Airbnb", supported: true };
    }
    if (
      /(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) &&
      (parsed.pathname.startsWith("/travel") || parsed.pathname.startsWith("/maps"))
    ) {
      return { id: "google", name: "Google Reviews", supported: true };
    }
    return { id: "generic", name: parsed.hostname, supported: false };
  } catch {
    return { id: "unknown", name: "Unknown Page", supported: false };
  }
}

export function getSentimentTier(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) {
    return { label: "Mixed", color: "yellow", emoji: "🟡", cssClass: "tier-yellow" };
  }
  if (numeric > 80) {
    return { label: "Positive", color: "green", emoji: "🟢", cssClass: "tier-green" };
  }
  if (numeric >= 50) {
    return { label: "Mixed", color: "yellow", emoji: "🟡", cssClass: "tier-yellow" };
  }
  return { label: "Negative", color: "red", emoji: "🔴", cssClass: "tier-red" };
}
