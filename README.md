# HostInsight: Review Analyzer (Chrome Extension)

A production-ready Manifest V3 Chrome Extension that scrapes guest reviews from **Booking.com**, **Airbnb**, and **Google Reviews**, and analyzes them with **Google Gemini** or **NVIDIA NIM** to produce actionable hospitality operations reports.

## Implemented Phases

- **Phase 1 — Setup & Architecture (Manifest V3):**
  - Chrome Side Panel UI (`sidepanel.html`), dedicated Options Page (`options.html`), Background Service Worker (`background.js`), Content Script (`content.js`), and printable PDF Report view (`report.html`).
  - Supports both **Google Gemini** (`gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-4-neon`, `gemini-4-carbon`, plus a **Fetch Live** button to pull models directly from your API key) and **NVIDIA NIM** (`meta/llama-3.1-70b-instruct`, `meta/llama-3.3-70b-instruct`, etc.) plus custom model overrides.
- **Phase 2 — Multi-OTA Scraper Engine (`content.js`):**
  - Extracts `author`, `date`, `rating`, `positiveText`, `negativeText`, `text`, and `roomType` from Booking.com, Airbnb, and Google Travel/Maps.
  - Supports both **Current Page** scraping and **Multi-Page / Auto-Scroll** scraping with live progress updates, deduplication, and mid-scrape cancellation.
- **Phase 3 — Prompt Engineering & AI Layer (`src/shared/prompts.js`, `src/shared/ai-client.js`):**
  - Enforces strict JSON structured output (`overall_sentiment`, `sentiment_score`, `top_praises`, `critical_issues`, `operational_action_items`, `staff_performance`).
  - API keys are stored securely in `chrome.storage.sync` via the Options Page (never hardcoded) with a built-in **Test API Connection** verifier.
- **Phase 4 — User Interface (`sidepanel.html`, `report.html`, `styles.css`):**
  - Executive Summary card with SVG Health Score gauge (`1-100`), color-coded Sentiment Badge (`🟢 >80`, `🟡 50–80`, `🔴 <50`), KPI cards, and rating distribution chart.
  - Severity-filtered Critical Issues cards, interactive persistent Actionable Checklist (with custom task creation), Staff Performance summary, Saved Reports History (`chrome.storage.local`), and one-click **PDF Report**, **CSV**, and **Markdown** exports.
- **Phase 5 — Message Passing Workflow:**
  - `sidepanel.js` → ensures `content.js` is injected → `SCRAPE_REVIEWS` → `content.js` returns review array → `sidepanel.js` forwards `ANALYZE` to `background.js` → `background.js` calls Gemini/NVIDIA NIM, validates JSON, saves report to `chrome.storage.local`, and returns it to the Side Panel.
- **Phase 6 — Edge Cases & Resilience:**
  - **Foreign Languages:** Automatically translates non-English reviews (Spanish, French, German, etc.) into the user's selected output language.
  - **Context Window Protection:** Strips HTML/CSS clutter, deduplicates reviews, and trims overflow batches safely within the provider's token budget.
  - **Resilience to OTA Layout Changes:** Multi-tier selector cascade (`data-testid` / `aria-label` → schema.org `[itemprop="review"]` → generic semantic fallback) without relying on fragile obfuscated CSS classes.
- **AI Review Reply Studio:**
  - Switch to the **💬 Reply to Reviews** tab in the Side Panel to draft tailored single or batch replies to every scraped review.
  - Choose **Reply Tone** (`Warm & Professional`, `Friendly & Personal`, `Formal & Executive`, `Empathetic & Apologetic`), **Reply Language** (`Match Guest Language` or fixed language), custom host signature, and optional extra context.
  - Edit replies inline, **Copy** to clipboard, **Fill on Page** directly into reply composers on Booking.com Extranet / Airbnb Host / Google Business Profile (without auto-submitting), track **Replied** status, and include drafted replies in CSV exports.

## How to Load in Chrome

1. Open Google Chrome and navigate to `chrome://extensions`.
2. Toggle **Developer mode** ON (top right).
3. Click **Load unpacked** and select this directory (`d:\projects\autoreply`).
4. Click the **HostInsight** icon in your Chrome toolbar to open the Side Panel.
5. Click **⚙ Settings** in the top right, choose **Google Gemini** or **NVIDIA NIM**, paste your API key, click **Test API Connection**, and click **Save Settings**.
6. Open any property review page on **Booking.com**, **Airbnb**, or **Google Reviews** and click **Extract & Analyze**.

## Running Automated Tests

```powershell
node --test tests/run-tests.mjs
```
