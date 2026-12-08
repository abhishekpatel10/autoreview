Here is a complete, production-grade roadmap to build a Chrome Extension that scrapes guest reviews from platforms like Booking.com, Airbnb, or Google, and analyzes them using the **Gemini API** or **NVIDIA NIM (API)**.

---

### **System Architecture Overview**
* **Frontend:** Chrome Extension (Manifest V3) using HTML/Tailwind CSS or React.
* **Scraper Layer:** Content Script injected into the OTA (Online Travel Agency) webpage.
* **Brain/LLM:** Google Gemini 1.5 Flash (Recommended for this due to its 1M+ token context window and low cost) or NVIDIA NIM (Llama 3.1 70B).
* **Storage:** Chrome Local Storage (for saving reports and caching).

---

## **Phase 1: Setup & Architecture (Days 1–2)**

### 1. Choose Your AI Provider
* **Option A: Google Gemini (Recommended):**
  * Use **Gemini 1.5 Flash**. It has a **1,000,000-token context window**, meaning you can dump 500+ reviews at once without pagination or chunking. Free tier is generous.
* **Option B: NVIDIA NIM:**
  * Uses hosted open-source models like `meta/llama-3.1-70b-instruct`. Great if you need specific open-weight performance or enterprise privacy.

### 2. Extension Architecture (Manifest V3)
You will need:
* `manifest.json`: Configuration, permissions, and metadata.
* `content_script.js`: Runs on Booking.com to grab DOM elements (reviews, ratings, dates).
* `background.js` (Service Worker): Handles API calls to Gemini/NVIDIA securely.
* `popup.html` / `sidepanel.html`: The UI to display sentiment, charts, and actionable items. *(Tip: Use the **Chrome Side Panel API**; it provides a much better UX than a small popup window).*

---

## **Phase 2: The Scraper Engine (Content Script) (Days 3–5)**

OTAs render reviews dynamically. Your extension must extract this data cleanly.

### 1. DOM Inspection
Inspect the review blocks on target sites:
* **Booking.com:** Look for classes like `[data-testid="review-card"]`, review text containers (positive/negative reviews are often split).
* **Airbnb:** Look for review modal selectors.

### 2. Scraper Strategy
Write functions in `content_script.js` to extract:
```javascript
// Example data structure to collect
const reviews = [
  {
    author: "John Doe",
    date: "October 2023",
    rating: 8.0,
    positiveText: "Great location and clean pool.",
    negativeText: "Air conditioning was very noisy.",
    roomType: "Deluxe Suite"
  }
];
```

### 3. Handle Pagination
* **Simple Approach:** Scrape only the reviews currently loaded on the screen. Add a button: *"Collect Reviews from this Page"*.
* **Advanced Approach:** Auto-scroll or programmatically click the "Next Page" button, wait for DOM changes, and aggregate reviews (e.g., scrape 5 pages = ~50 reviews).

---

## **Phase 3: Prompt Engineering & AI Layer (Days 6–7)**

The key to actionable output is a structured JSON response from the LLM.

### 1. System Prompt Design
```text
You are an expert Hospitality Operations Analyst. Analyze the following property reviews. 
Extract common patterns and provide actionable insights for the property manager.

Output your response strictly in the following JSON format:
{
  "overall_sentiment": "Positive" | "Mixed" | "Negative",
  "sentiment_score": 1-100,
  "top_praises": ["Feature 1", "Feature 2"],
  "critical_issues": [
    {"issue": "AC Noise", "frequency": 4, "severity": "High", "room_affected": "Deluxe Suite"}
  ],
  "operational_action_items": [
    "Call technician for AC maintenance in Deluxe rooms",
    "Improve Wi-Fi signal on second floor"
  ],
  "staff_performance": "Summary of mentions regarding host/cleaners/staff"
}
```

### 2. Calling the API (via Background Script)
Do not store your API key hardcoded in the frontend. Allow the user to input their API key via an **Options Page** in the extension, saved in `chrome.storage.sync`.

* **Gemini API Call:**
  Send a `POST` request to `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}` with `generationConfig: { response_mime_type: "application/json" }`.

---

## **Phase 4: User Interface (UI/UX) (Days 8–10)**

Use standard HTML/Tailwind CSS or a bundler like **Vite + React**.

### Recommended UI Features:
1. **"Extract & Analyze" Button:** Shows a loading spinner while scraping and waiting for the LLM.
2. **Executive Summary Card:**
   * Health score (e.g., 78/100).
   * Sentiment badge (🟢 Green for >80, 🟡 Yellow for 50-80, 🔴 Red for <50).
3. **Actionable Checklist:** An interactive checklist of operational fixes based on negative reviews.
4. **Export Options:** Button to export the analysis as a PDF or CSV report for maintenance teams.

---

## **Phase 5: Chrome Extension Setup Details (Implementation Blueprint)**

Here is how your core files should be organized:

### 1. `manifest.json`
```json
{
  "manifest_version": 3,
  "name": "HostInsight: Review Analyzer",
  "version": "1.0",
  "permissions": [
    "activeTab",
    "storage",
    "sidePanel"
  ],
  "host_permissions": [
    "https://*.booking.com/*",
    "https://*.airbnb.com/*",
    "https://generativelanguage.googleapis.com/*",
    "https://integrate.api.nvidia.com/*"
  ],
  "side_panel": {
    "default_path": "sidepanel.html"
  },
  "background": {
    "service_worker": "background.js"
  },
  "content_scripts": [
    {
      "matches": ["https://*.booking.com/*"],
      "js": ["content.js"]
    }
  ]
}
```

### 2. Message Passing Workflow
1. User clicks **"Analyze Reviews"** in the Side Panel.
2. `sidepanel.js` sends a message to `content.js`: `{ action: "SCRAPE_REVIEWS" }`.
3. `content.js` scrapes the DOM and returns the review array to `sidepanel.js`.
4. `sidepanel.js` forwards the reviews to `background.js`: `{ action: "ANALYZE", data: reviews }`.
5. `background.js` calls the Gemini/NVIDIA API, retrieves the JSON response, and sends it back to `sidepanel.js` to render the UI.

---

## **Phase 6: Edge Cases & Enhancements (Days 11–14)**

1. **Handling Foreign Languages:**
   * Booking.com contains reviews in Spanish, French, German, etc.
   * Add to your prompt: *"Translate non-English reviews automatically and summarize everything in English."*
2. **Context Window Protection:**
   * If scraping 1,000+ reviews, strip out unnecessary CSS classes or metadata. Only send the date, score, and review text.
3. **Resilience to OTA Layout Changes:**
   * Booking.com updates their HTML classes regularly. Use robust selectors like `aria-label`, data attributes, or fallback heuristics instead of relying on obfuscated CSS class names (e.g., `.ab23f`).

---

## **Recommended Starting Tech Stack**
* **Framework:** Vanilla JS or Vite + React (if you want polished charts like Chart.js).
* **Styling:** Tailwind CSS.
* **LLM:** **Google Gemini 1.5 Flash** (easiest to integrate, fast, handles massive volumes of reviews effortlessly).
* **Development Tooling:** Chrome Extensions Developer Mode (`chrome://extensions`).