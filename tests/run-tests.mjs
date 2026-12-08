import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

import {
  ACTIONS,
  CONTEXT_CHAR_LIMITS,
  PROVIDERS,
  detectPlatformFromUrl,
  getSentimentTier,
} from "../src/shared/constants.js";
import {
  buildSystemPrompt,
  buildUserPrompt,
  normalizeAnalysisResult,
  parseJsonFromLLMText,
  prepareReviewsForLLM,
} from "../src/shared/prompts.js";
import {
  analyzeReviews,
  callGemini,
  callNvidiaNim,
  generateBatchReplies,
  generateReviewReply,
  listGeminiModels,
  testProviderConnection,
} from "../src/shared/ai-client.js";
import {
  clearAllReports,
  createReportId,
  deleteReport,
  getReportById,
  loadReports,
  loadSettings,
  saveReport,
  saveSettings,
  updateReportChecklist,
  updateReportReplies,
} from "../src/shared/storage.js";
import {
  buildReportCsv,
  buildReportMarkdown,
  computeReviewStats,
  csvCell,
  escapeHtml,
  slugifyFilename,
} from "../src/shared/exporters.js";

const ROOT = path.resolve(import.meta.dirname, "..");

/* ------------------------------------------------------------------
 * 1. Manifest V3 & File Integrity Checks (Phase 1 & Phase 5)
 * ------------------------------------------------------------------ */
test("manifest.json is valid Manifest V3 and all referenced files exist", () => {
  const manifestPath = path.join(ROOT, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "HostInsight: Review Analyzer");
  assert.ok(manifest.permissions.includes("activeTab"));
  assert.ok(manifest.permissions.includes("storage"));
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(manifest.host_permissions.includes("https://*.booking.com/*"));
  assert.ok(manifest.host_permissions.includes("https://*.airbnb.com/*"));
  assert.ok(manifest.host_permissions.includes("https://generativelanguage.googleapis.com/*"));
  assert.ok(manifest.host_permissions.includes("https://integrate.api.nvidia.com/*"));

  const referencedFiles = [
    manifest.side_panel.default_path,
    manifest.options_ui.page,
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((cs) => cs.js),
    ...Object.values(manifest.icons),
  ];

  for (const rel of referencedFiles) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Referenced file missing: ${rel}`);
    assert.ok(fs.statSync(abs).size > 0, `Referenced file is empty: ${rel}`);
  }
});

test("HTML pages comply with Manifest V3 CSP (no inline scripts or external CDN scripts)", () => {
  for (const htmlFile of ["sidepanel.html", "options.html", "report.html"]) {
    const html = fs.readFileSync(path.join(ROOT, htmlFile), "utf8");
    // Ensure no inline <script> blocks with code inside
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptTags.length >= 1, `${htmlFile} should load a local JS script`);
    for (const [, attrs, body] of scriptTags) {
      assert.equal(body.trim(), "", `${htmlFile} must not contain inline JS`);
      assert.ok(!/https?:\/\//i.test(attrs), `${htmlFile} must not load external CDN scripts`);
    }
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${htmlFile} must not contain inline event handlers`);
  }
});

/* ------------------------------------------------------------------
 * 2. Platform Detection & Sentiment Tier Helpers (Phase 1 & Phase 4)
 * ------------------------------------------------------------------ */
test("detectPlatformFromUrl identifies Booking, Airbnb, Google, and unsupported URLs", () => {
  assert.equal(detectPlatformFromUrl("https://www.booking.com/hotel/us/grand.html").id, "booking");
  assert.equal(detectPlatformFromUrl("https://www.airbnb.com/rooms/12345").id, "airbnb");
  assert.equal(detectPlatformFromUrl("https://www.airbnb.co.uk/rooms/999").id, "airbnb");
  assert.equal(detectPlatformFromUrl("https://www.google.com/travel/hotels/entity/abc").id, "google");
  assert.equal(detectPlatformFromUrl("https://www.google.com/maps/place/Hotel").id, "google");
  assert.equal(detectPlatformFromUrl("chrome://extensions").supported, false);
});

test("getSentimentTier applies exact thresholds (>80 green, 50-80 yellow, <50 red)", () => {
  assert.equal(getSentimentTier(81).color, "green");
  assert.equal(getSentimentTier(80).color, "yellow");
  assert.equal(getSentimentTier(50).color, "yellow");
  assert.equal(getSentimentTier(49).color, "red");
});

/* ------------------------------------------------------------------
 * 3. Prompt Engineering, Foreign Language & Context Protection (Phase 3 & Phase 6)
 * ------------------------------------------------------------------ */
test("buildSystemPrompt includes schema and foreign language translation directive", () => {
  const prompt = buildSystemPrompt("English");
  assert.ok(prompt.includes("overall_sentiment"));
  assert.ok(prompt.includes("sentiment_score"));
  assert.ok(prompt.includes("top_praises"));
  assert.ok(prompt.includes("critical_issues"));
  assert.ok(prompt.includes("operational_action_items"));
  assert.ok(prompt.includes("staff_performance"));
  assert.ok(prompt.includes("Translate non-English reviews automatically"));
});

test("prepareReviewsForLLM strips HTML, deduplicates, and enforces context window limit", () => {
  const raw = [
    {
      author: "John",
      date: "Oct 2025",
      rating: 8,
      roomType: "<b>Deluxe Suite</b>",
      positiveText: "  Great <em>pool</em> and view.  ",
      negativeText: "AC was noisy.",
      extraJunkClass: ".ab23f",
    },
    // Exact duplicate
    {
      author: "John",
      date: "Oct 2025",
      rating: 8,
      roomType: "Deluxe Suite",
      positiveText: "Great pool and view.",
      negativeText: "AC was noisy.",
    },
    // Empty review should be skipped
    { author: "Ghost", date: "", rating: null, positiveText: "", negativeText: "" },
  ];

  const prepared = prepareReviewsForLLM(raw, PROVIDERS.GEMINI);
  assert.equal(prepared.totalUnique, 1);
  assert.equal(prepared.includedCount, 1);
  assert.equal(prepared.payload[0].room, "Deluxe Suite");
  assert.equal(prepared.payload[0].pos, "Great pool and view.");
  assert.equal(prepared.payload[0].extraJunkClass, undefined);

  // Stress test 1,200 large reviews against NVIDIA context cap
  const huge = Array.from({ length: 1200 }, (_, i) => ({
    author: `Guest ${i}`,
    date: "2025",
    rating: 7,
    positiveText: `Review #${i} ` + "great stay ".repeat(30),
    negativeText: `Issue #${i} ` + "noisy ac ".repeat(20),
  }));
  const trimmed = prepareReviewsForLLM(huge, PROVIDERS.NVIDIA);
  assert.ok(trimmed.estimatedChars <= CONTEXT_CHAR_LIMITS[PROVIDERS.NVIDIA]);
  assert.ok(trimmed.truncatedCount > 0);
  assert.ok(trimmed.includedCount > 100);
});

test("parseJsonFromLLMText & normalizeAnalysisResult handle fenced JSON and normalize edge cases", () => {
  const raw = [
    "```json",
    JSON.stringify({
      overall_sentiment: "mixed",
      sentiment_score: 120, // should clamp to 100
      top_praises: ["Clean pool", "Great breakfast"],
      critical_issues: [
        { issue: "Slow elevator", frequency: 2, severity: "low", room_affected: "" },
        { issue: "AC Noise", frequency: 5, severity: "HIGH", room_affected: "Deluxe Suite" },
      ],
      operational_action_items: ["Service AC units in Deluxe Suite"],
      staff_performance: "Front desk was welcoming.",
      languages_detected: ["English", "Spanish"],
    }),
    "```",
  ].join("\n");

  const parsed = parseJsonFromLLMText(raw);
  const normalized = normalizeAnalysisResult(parsed);

  assert.equal(normalized.overall_sentiment, "Mixed");
  assert.equal(normalized.sentiment_score, 100);
  assert.equal(normalized.critical_issues[0].issue, "AC Noise"); // High severity sorted first
  assert.equal(normalized.critical_issues[0].severity, "High");
  assert.equal(normalized.critical_issues[1].room_affected, "General / Multiple Rooms");
  assert.deepEqual(normalized.languages_detected, ["English", "Spanish"]);
});

/* ------------------------------------------------------------------
 * 4. AI Clients: Gemini & NVIDIA NIM with Mocked Fetch (Phase 3)
 * ------------------------------------------------------------------ */
test("analyzeReviews works end-to-end with Google Gemini mocked response", async () => {
  let capturedUrl = "";
  let capturedBody = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    overall_sentiment: "Positive",
                    sentiment_score: 86,
                    top_praises: ["Great location", "Clean pool"],
                    critical_issues: [
                      { issue: "AC Noise", frequency: 3, severity: "High", room_affected: "Deluxe Suite" },
                    ],
                    operational_action_items: ["Call technician for AC maintenance in Deluxe rooms"],
                    staff_performance: "Guests praised the friendly reception team.",
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const res = await analyzeReviews({
    reviews: [
      {
        author: "John Doe",
        date: "October 2025",
        rating: 8.5,
        positiveText: "Great location and clean pool.",
        negativeText: "Air conditioning was very noisy.",
        roomType: "Deluxe Suite",
      },
    ],
    meta: { propertyName: "Ocean View Resort", platform: "booking" },
    settings: {
      provider: PROVIDERS.GEMINI,
      geminiApiKey: "test-gemini-key",
      geminiModel: "gemini-4-hydrogen",
      outputLanguage: "English",
    },
    fetchImpl: mockFetch,
  });

  assert.ok(capturedUrl.includes("generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent"));
  assert.equal(capturedBody.generationConfig.response_mime_type, "application/json");
  assert.equal(res.analysis.sentiment_score, 86);
  assert.equal(res.analysis.overall_sentiment, "Positive");
  assert.equal(res.meta.provider, "gemini");
});

test("analyzeReviews works with NVIDIA NIM and retries cleanly when response_format is rejected", async () => {
  let callCount = 0;
  const mockFetch = async (_url, init) => {
    callCount += 1;
    const body = JSON.parse(init.body);
    if (callCount === 1 && body.response_format) {
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "response_format not supported" }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                overall_sentiment: "Mixed",
                sentiment_score: 68,
                top_praises: ["Fast check-in"],
                critical_issues: [
                  { issue: "Weak Wi-Fi", frequency: 2, severity: "Medium", room_affected: "2nd Floor" },
                ],
                operational_action_items: ["Install Wi-Fi repeater on second floor"],
                staff_performance: "Helpful cleaners.",
              }),
            },
          },
        ],
      }),
    };
  };

  const res = await analyzeReviews({
    reviews: [{ author: "Maria", date: "Nov 2025", rating: 7, text: "Wi-Fi lento en el segundo piso." }],
    meta: { propertyName: "City Inn", platform: "airbnb" },
    settings: {
      provider: PROVIDERS.NVIDIA,
      nvidiaApiKey: "nvapi-test",
      nvidiaModel: "meta/llama-3.1-70b-instruct",
    },
    fetchImpl: mockFetch,
  });

  assert.equal(callCount, 2);
  assert.equal(res.analysis.sentiment_score, 68);
  assert.equal(res.meta.provider, "nvidia");
});

test("testProviderConnection reports friendly error on 401 unauthorized", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ error: { message: "API key not valid" } }),
  });

  await assert.rejects(
    () =>
      testProviderConnection({
        settings: { provider: PROVIDERS.GEMINI, geminiApiKey: "bad-key" },
        fetchImpl: mockFetch,
      }),
    /rejected your API key/i
  );
});

test("listGeminiModels filters generateContent Gemini models from API response", async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      models: [
        { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-embedding-2", displayName: "Gemini Embedding 2", supportedGenerationMethods: ["embedContent"] },
      ],
    }),
  });

  const models = await listGeminiModels({ apiKey: "test-key", fetchImpl: mockFetch });
  assert.equal(models.length, 2);
  assert.equal(models[0].id, "gemini-4-hydrogen");
  assert.equal(models[1].id, "gemini-3.8-flash");
});

/* ------------------------------------------------------------------
 * 5. Scraper Engine Tests (Booking.com, Airbnb, Google, Generic)
 * ------------------------------------------------------------------ */
function createMockElement(tag, { attrs = {}, text = "", children = [], innerHTML = "" } = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    attrs,
    textContent: text,
    innerText: text,
    innerHTML,
    children,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children || []) {
          if (matchesSimpleSelector(child, sel)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    },
  };
  return el;
}

function matchesSimpleSelector(el, selector) {
  const parts = selector.split(",").map((s) => s.trim());
  return parts.some((part) => {
    // Handle simple attribute selectors like [data-testid="review-card"] or [aria-label*="star" i]
    const attrEq = part.match(/^([a-z0-9]*)?\[([a-z0-9_-]+)="([^"]+)"\]$/i);
    if (attrEq) {
      const [, tag, attr, val] = attrEq;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      return el.getAttribute(attr) === val;
    }
    const attrHas = part.match(/^([a-z0-9]*)?\[([a-z0-9_-]+)\]$/i);
    if (attrHas) {
      const [, tag, attr] = attrHas;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      return el.getAttribute(attr) !== null;
    }
    const attrContains = part.match(/^([a-z0-9]*)?\[([a-z0-9_-]+)\*="([^"]+)"(?:\s*i)?\]$/i);
    if (attrContains) {
      const [, tag, attr, val] = attrContains;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      const actual = el.getAttribute(attr);
      return actual !== null && actual.toLowerCase().includes(val.toLowerCase());
    }
    const classMatch = part.match(/^([a-z0-9]*)?\.([a-z0-9_-]+)$/i);
    if (classMatch) {
      const [, tag, cls] = classMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      const classes = (el.getAttribute("class") || "").split(/\s+/);
      return classes.includes(cls);
    }
    if (/^[a-z0-9]+$/i.test(part)) {
      return el.tagName === part.toUpperCase();
    }
    return false;
  });
}

test("content.js scrapes Booking.com, Airbnb, and schema.org fallback cleanly", () => {
  const require = createRequire(import.meta.url);
  delete globalThis.__HOSTINSIGHT_CONTENT_LOADED__;
  const scraper = require(path.join(ROOT, "content.js"));

  assert.equal(scraper.parseRatingNumber("Scored 8,5 out of 10", 10), 8.5);
  assert.equal(scraper.parseRatingNumber("Rating, 4.5 stars", 5), 4.5);

  // Booking.com mock DOM
  const bookingDoc = createMockElement("document", {
    children: [
      createMockElement("h2", { attrs: { "data-testid": "property-name" }, text: "Grand Seaside Hotel" }),
      createMockElement("div", {
        attrs: { "data-testid": "review-card" },
        children: [
          createMockElement("div", { attrs: { "data-testid": "review-avatar" }, text: "Alice Martin" }),
          createMockElement("span", { attrs: { "data-testid": "review-date" }, text: "Reviewed: October 2025" }),
          createMockElement("div", { attrs: { "data-testid": "review-score", "aria-label": "Scored 8.5" }, text: "8.5" }),
          createMockElement("div", { attrs: { "data-testid": "review-positive-text" }, text: "Great location and clean pool." }),
          createMockElement("div", { attrs: { "data-testid": "review-negative-text" }, text: "Air conditioning was very noisy." }),
          createMockElement("div", { attrs: { "data-testid": "review-room-name" }, text: "Deluxe Suite" }),
        ],
      }),
    ],
  });
  bookingDoc.title = "Grand Seaside Hotel - Booking.com";

  assert.equal(scraper.extractPropertyName(bookingDoc, "booking"), "Grand Seaside Hotel");
  const bookingReviews = scraper.scrapeBookingPage(bookingDoc);
  assert.equal(bookingReviews.length, 1);
  assert.equal(bookingReviews[0].author, "Alice Martin");
  assert.equal(bookingReviews[0].date, "October 2025");
  assert.equal(bookingReviews[0].rating, 8.5);
  assert.equal(bookingReviews[0].positiveText, "Great location and clean pool.");
  assert.equal(bookingReviews[0].negativeText, "Air conditioning was very noisy.");
  assert.equal(bookingReviews[0].roomType, "Deluxe Suite");

  // Airbnb mock DOM
  const airbnbDoc = createMockElement("document", {
    children: [
      createMockElement("h1", { text: "Cozy Downtown Loft" }),
      createMockElement("div", {
        attrs: { role: "dialog" },
        children: [
          createMockElement("div", {
            attrs: { "data-review-id": "rev-1" },
            children: [
              createMockElement("h3", { text: "Carlos" }),
              createMockElement("time", { text: "September 2025" }),
              createMockElement("span", { attrs: { "aria-label": "Rating, 4 stars" } }),
              createMockElement("span", { text: "Wonderful host and very bright apartment, though street noise at night." }),
            ],
          }),
        ],
      }),
    ],
  });
  const airbnbReviews = scraper.scrapeAirbnbPage(airbnbDoc);
  assert.equal(airbnbReviews.length, 1);
  assert.equal(airbnbReviews[0].author, "Carlos");
  assert.equal(airbnbReviews[0].rating, 4);
  assert.equal(airbnbReviews[0].ratingScale, 5);
  assert.ok(airbnbReviews[0].text.includes("Wonderful host"));

  // Schema.org fallback
  const genericDoc = createMockElement("document", {
    children: [
      createMockElement("article", {
        attrs: { itemprop: "review" },
        children: [
          createMockElement("span", { attrs: { itemprop: "author" }, text: "Elena" }),
          createMockElement("meta", { attrs: { itemprop: "ratingValue", content: "9" } }),
          createMockElement("p", { attrs: { itemprop: "reviewBody" }, text: "Spotless bathroom and super quiet rooms." }),
        ],
      }),
    ],
  });
  const fallbackReviews = scraper.scrapeCurrentDom(genericDoc, "booking");
  assert.equal(fallbackReviews.length, 1);
  assert.equal(fallbackReviews[0].author, "Elena");
  assert.equal(fallbackReviews[0].rating, 9);
});

/* ------------------------------------------------------------------
 * 6. Storage & Exporters Tests (Phase 4)
 * ------------------------------------------------------------------ */
function createMemoryStorage() {
  const makeArea = () => {
    const store = {};
    return {
      async get(key) {
        return { [key]: store[key] };
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    };
  };
  return { sync: makeArea(), local: makeArea() };
}

test("storage module persists settings, reports, and checklist updates", async () => {
  const mem = createMemoryStorage();
  const savedSettings = await saveSettings({ provider: PROVIDERS.NVIDIA, nvidiaApiKey: "nv-123" }, mem);
  assert.equal(savedSettings.provider, PROVIDERS.NVIDIA);
  const reloaded = await loadSettings(mem);
  assert.equal(reloaded.nvidiaApiKey, "nv-123");

  const repId = createReportId();
  await saveReport(
    {
      id: repId,
      propertyName: "Alpine Lodge",
      platform: "booking",
      createdAt: new Date().toISOString(),
      analysis: {
        overall_sentiment: "Positive",
        sentiment_score: 88,
        top_praises: ["Warm fireplace"],
        critical_issues: [],
        operational_action_items: ["Restock firewood"],
        staff_performance: "Great host",
      },
      reviews: [{ rating: 9, ratingScale: 10 }],
      checklistState: { checked: [], customItems: [] },
    },
    mem
  );

  const updated = await updateReportChecklist(repId, [0], ["Inspect sauna thermostat"], mem);
  assert.deepEqual(updated.checklistState.checked, [0]);
  assert.deepEqual(updated.checklistState.customItems, ["Inspect sauna thermostat"]);

  const fetched = await getReportById(repId, mem);
  assert.equal(fetched.propertyName, "Alpine Lodge");

  await deleteReport(repId, mem);
  assert.equal((await loadReports(mem)).length, 0);

  await clearAllReports(mem);
  assert.equal((await loadReports(mem)).length, 0);
});

test("exporters generate safe CSV, Markdown, stats, and HTML escaping", () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  assert.equal(csvCell("=CMD()"), "'=CMD()");
  assert.equal(slugifyFilename("Grand Hotel & Spa! (2026)"), "grand-hotel-spa-2026");

  const stats = computeReviewStats([
    { rating: 9.5, ratingScale: 10 },
    { rating: 4, ratingScale: 5 }, // normalized to 8
    { rating: 3, ratingScale: 10 },
  ]);
  assert.equal(stats.ratedCount, 3);
  assert.equal(stats.avgRating, 6.8);
  assert.equal(stats.buckets["9-10"], 1);
  assert.equal(stats.buckets["7-8"], 1);
  assert.equal(stats.buckets["1-4"], 1);

  const sampleReport = {
    propertyName: "Ocean Villa",
    platform: "booking",
    url: "https://www.booking.com/hotel/test.html",
    createdAt: "2026-12-07T12:00:00.000Z",
    meta: { provider: "gemini", model: "gemini-2.5-flash", analyzedCount: 2 },
    analysis: {
      overall_sentiment: "Mixed",
      sentiment_score: 74,
      top_praises: ["Clean pool"],
      critical_issues: [{ issue: "AC Noise", frequency: 2, severity: "High", room_affected: "Deluxe Suite" }],
      operational_action_items: ["Call AC technician"],
      staff_performance: "Very responsive host.",
    },
    checklistState: { checked: [0], customItems: ["Check Wi-Fi router"] },
    reviews: [{ author: "John", date: "Oct 2026", rating: 8, roomType: "Deluxe Suite", positiveText: "Nice pool", negativeText: "Noisy AC" }],
  };

  const csv = buildReportCsv(sampleReport);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes("Ocean Villa"));
  assert.ok(csv.includes("AC Noise,High,2,Deluxe Suite"));
  assert.ok(csv.includes("Completed,Call AC technician"));
  assert.ok(csv.includes("Pending,Check Wi-Fi router"));

  const md = buildReportMarkdown(sampleReport);
  assert.ok(md.includes("# HostInsight Report: Ocean Villa"));
  assert.ok(md.includes("- [x] Call AC technician"));
  assert.ok(md.includes("- [ ] Check Wi-Fi router"));
});

/* ------------------------------------------------------------------
 * 7. AI Review Reply Studio Tests (Single, Batch, Storage, Page Fill)
 * ------------------------------------------------------------------ */
test("generateReviewReply & generateBatchReplies draft tailored replies with tone and signature", async () => {
  let capturedPrompt = "";
  const mockGeminiFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    capturedPrompt = body.system_instruction.parts[0].text;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    reply: "Hi Alice, thank you for highlighting our pool! We are inspecting the AC in your Deluxe Suite right away. — Grand Seaside Team",
                    detected_language: "English",
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const single = await generateReviewReply({
    review: {
      author: "Alice",
      rating: 8,
      ratingScale: 10,
      positiveText: "Great pool",
      negativeText: "AC noise",
      roomType: "Deluxe Suite",
    },
    meta: { propertyName: "Grand Seaside Hotel", platform: "booking" },
    options: {
      tone: "empathetic_recovery",
      replyLanguage: "auto",
      signature: "Grand Seaside Team",
    },
    settings: {
      provider: PROVIDERS.GEMINI,
      geminiApiKey: "test-key",
      geminiModel: "gemini-4-hydrogen",
    },
    fetchImpl: mockGeminiFetch,
  });

  assert.ok(capturedPrompt.includes("Grand Seaside Hotel"));
  assert.ok(capturedPrompt.includes("Grand Seaside Team"));
  assert.ok(capturedPrompt.includes("same language as the guest's review"));
  assert.ok(single.reply.includes("Hi Alice"));
  assert.equal(single.detected_language, "English");

  const mockNvidiaFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              replies: [
                { index: 0, reply: "Gracias Maria por tu visita.", detected_language: "Spanish" },
                { index: 1, reply: "Thank you John for staying with us!", detected_language: "English" },
              ],
            }),
          },
        },
      ],
    }),
  });

  const batch = await generateBatchReplies({
    reviews: [
      { author: "Maria", text: "Muy buena ubicacion." },
      { author: "John", text: "Loved the breakfast!" },
    ],
    meta: { propertyName: "City Inn", platform: "airbnb" },
    settings: {
      provider: PROVIDERS.NVIDIA,
      nvidiaApiKey: "nv-key",
      nvidiaModel: "meta/llama-3.1-70b-instruct",
    },
    fetchImpl: mockNvidiaFetch,
  });

  assert.equal(batch.replies.length, 2);
  assert.equal(batch.replies[0].index, 0);
  assert.equal(batch.replies[0].detected_language, "Spanish");
  assert.equal(batch.replies[1].index, 1);
});

test("updateReportReplies persists replies and buildReportCsv exports them", async () => {
  const mem = createMemoryStorage();
  const repId = createReportId();
  await saveReport(
    {
      id: repId,
      propertyName: "Harbor Suites",
      platform: "booking",
      createdAt: "2026-12-07T18:00:00.000Z",
      analysis: {
        overall_sentiment: "Positive",
        sentiment_score: 90,
        top_praises: ["Sea view"],
        critical_issues: [],
        operational_action_items: [],
        staff_performance: "Great team",
      },
      reviews: [{ author: "Sam", date: "Dec 2026", rating: 9, positiveText: "Loved the sea view" }],
      checklistState: { checked: [], customItems: [] },
      replies: {},
    },
    mem
  );

  const updated = await updateReportReplies(
    repId,
    {
      0: { text: "Thank you Sam for enjoying the sea view!", status: "replied", detectedLanguage: "English" },
    },
    mem
  );
  assert.equal(updated.replies["0"].status, "replied");

  const csv = buildReportCsv(updated);
  assert.ok(csv.includes("Drafted Reply,Reply Status"));
  assert.ok(csv.includes("Thank you Sam for enjoying the sea view!,replied"));
});

test("content.js fillReviewReplyOnPage locates review card, opens composer, and fills reply", async () => {
  const require = createRequire(import.meta.url);
  delete globalThis.__HOSTINSIGHT_CONTENT_LOADED__;
  const scraper = require(path.join(ROOT, "content.js"));

  let dispatchedEvents = [];
  const textarea = createMockElement("textarea", { attrs: { placeholder: "Write your reply..." } });
  textarea.value = "";
  textarea.focus = () => {};
  textarea.scrollIntoView = () => {};
  textarea.dispatchEvent = (evt) => dispatchedEvents.push(evt.type);

  const card = createMockElement("div", {
    attrs: { "data-review-id": "rev-42" },
    text: "Alice Martin Great location and clean pool.",
    children: [],
  });
  const replyBtn = createMockElement("button", { text: "Reply" });
  replyBtn.click = () => {
    card.children.push(textarea);
  };
  card.children.push(replyBtn);

  const prevDoc = globalThis.document;
  globalThis.document = createMockElement("document", { children: [card] });

  try {
    const res = await scraper.fillReviewReplyOnPage({
      review: { reviewId: "rev-42", author: "Alice Martin", positiveText: "Great location and clean pool." },
      replyText: "Thank you Alice for staying with us!",
    });
    assert.equal(res.ok, true);
    assert.equal(res.method, "textarea");
    assert.equal(textarea.value, "Thank you Alice for staying with us!");
    assert.ok(dispatchedEvents.includes("input"));
    assert.ok(dispatchedEvents.includes("change"));

    // Test graceful message when no reply box exists on a public listing page
    globalThis.document = createMockElement("document", { children: [] });
    const missingRes = await scraper.fillReviewReplyOnPage({
      review: { author: "Guest" },
      replyText: "Hello",
    });
    assert.equal(missingRes.ok, false);
    assert.ok(/No reply input box found/i.test(missingRes.error));
  } finally {
    globalThis.document = prevDoc;
  }
});
