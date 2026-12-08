/**
 * HostInsight Content Script (Phase 2 & Phase 6)
 * Resilient multi-OTA review scraper for Booking.com, Airbnb, and Google Reviews,
 * with schema.org & heuristic fallbacks and multi-page / auto-scroll pagination.
 */
(function initHostInsightContentScript(globalScope) {
  if (globalScope.__HOSTINSIGHT_CONTENT_LOADED__) {
    return;
  }
  globalScope.__HOSTINSIGHT_CONTENT_LOADED__ = true;

  let cancelRequested = false;

  /* ------------------------------------------------------------------
   * Utilities
   * ------------------------------------------------------------------ */
  function normalizeSpace(str) {
    return String(str || "")
      .replace(/[\u0000-\u001F\u007F]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function safeText(el) {
    if (!el) return "";
    return normalizeSpace(el.innerText !== undefined ? el.innerText : el.textContent);
  }

  function queryFirst(root, selectors) {
    if (!root) return null;
    for (const sel of selectors) {
      try {
        const match = root.querySelector(sel);
        if (match) return match;
      } catch {
        // Ignore invalid selector in older engines
      }
    }
    return null;
  }

  function queryAllFirstMatch(root, selectorGroups) {
    if (!root) return [];
    for (const sel of selectorGroups) {
      try {
        const nodes = Array.from(root.querySelectorAll(sel));
        if (nodes.length > 0) return nodes;
      } catch {
        // Ignore invalid selector
      }
    }
    return [];
  }

  /**
   * Parse localized numeric ratings (e.g. "8.5", "8,5", "Scored 9.2", "4.5 out of 5 stars").
   */
  function parseRatingNumber(raw, maxExpected = 10) {
    if (raw === null || raw === undefined) return null;
    const str = String(raw).replace(/,/g, ".");
    const matches = str.match(/\d+(?:\.\d+)?/g);
    if (!matches) return null;
    for (const m of matches) {
      const val = parseFloat(m);
      if (Number.isFinite(val) && val > 0 && val <= maxExpected) {
        return Math.round(val * 10) / 10;
      }
    }
    return null;
  }

  function buildFingerprint(r) {
    return [
      normalizeSpace(r.author).toLowerCase(),
      normalizeSpace(r.date).toLowerCase(),
      String(r.rating ?? ""),
      normalizeSpace(r.positiveText).toLowerCase().slice(0, 120),
      normalizeSpace(r.negativeText).toLowerCase().slice(0, 120),
      normalizeSpace(r.text).toLowerCase().slice(0, 120),
    ].join("|");
  }

  function detectPlatform(urlString) {
    const url = urlString || (globalScope.location ? globalScope.location.href : "");
    try {
      const parsed = new URL(url);
      if (/(^|\.)booking\.com$/i.test(parsed.hostname)) return "booking";
      if (/(^|\.)airbnb\.[a-z.]+$/i.test(parsed.hostname)) return "airbnb";
      if (
        /(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) &&
        (parsed.pathname.startsWith("/travel") || parsed.pathname.startsWith("/maps"))
      ) {
        return "google";
      }
    } catch {
      // Fallback for file:// or test environments
      if (globalScope.document?.querySelector('[data-testid="review-card"]')) return "booking";
      if (globalScope.document?.querySelector('[data-review-id]')) return "airbnb";
    }
    return "generic";
  }

  function extractPropertyName(doc, platform) {
    const selectorsByPlatform = {
      booking: [
        '[data-testid="property-name"]',
        "h2.pp-header__title",
        "#hp_hotel_name h2",
        "#hp_hotel_name",
        "h1",
      ],
      airbnb: [
        'div[data-section-id="TITLE_DEFAULT"] h1',
        "h1",
      ],
      google: [
        "h1.DUwDvf",
        'h1[role="heading"]',
        "h1",
      ],
      generic: ["h1", "h2"],
    };

    const el = queryFirst(doc, selectorsByPlatform[platform] || selectorsByPlatform.generic);
    const heading = safeText(el);
    if (heading && heading.length >= 2 && heading.length <= 160) {
      return heading;
    }

    const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content");
    if (ogTitle) {
      return normalizeSpace(ogTitle.split("|")[0].split("—")[0].split(" - ")[0]);
    }
    return normalizeSpace((doc.title || "Property").split("|")[0].split(" - ")[0]);
  }

  /* ------------------------------------------------------------------
   * Platform 1: Booking.com Scraper
   * ------------------------------------------------------------------ */
  function scrapeBookingPage(doc) {
    const cards = queryAllFirstMatch(doc, [
      '[data-testid="review-card"]',
      '[data-testid="review-card-wrapper"]',
      "li.review_list_new_item_block",
      ".c-review-block",
      '[itemprop="review"]',
    ]);

    const reviews = [];

    for (const card of cards) {
      const authorEl = queryFirst(card, [
        '[data-testid="review-avatar"] span',
        '[data-testid="review-avatar"] div',
        '[data-testid="review-avatar"]',
        ".bui-avatar-block__title",
        '[itemprop="author"]',
      ]);

      const dateEl = queryFirst(card, [
        '[data-testid="review-date"]',
        '[data-testid="review-stay-date"]',
        ".c-review-block__date",
        "time",
      ]);

      const ratingEl = queryFirst(card, [
        '[data-testid="review-score"] [aria-hidden="true"]',
        '[data-testid="review-score"]',
        ".bui-review-score__badge",
        '[aria-label*="Scored"]',
        '[itemprop="ratingValue"]',
      ]);

      const positiveEl = queryFirst(card, [
        '[data-testid="review-positive-text"]',
        ".c-review__row--positive .c-review__body",
        '[aria-label*="Liked"] ~ div',
      ]);

      const negativeEl = queryFirst(card, [
        '[data-testid="review-negative-text"]',
        ".c-review__row--negative .c-review__body",
        '[aria-label*="Disliked"] ~ div',
      ]);

      const titleEl = queryFirst(card, [
        '[data-testid="review-title"]',
        ".c-review-block__title",
        "h3",
        "h4",
      ]);

      const roomEl = queryFirst(card, [
        '[data-testid="review-room-name"]',
        ".c-review-block__room-info-row .bui-list__body",
        ".c-review-block__room-info-row",
        ".room_info_heading",
        '[data-testid="review-room-info"]',
      ]);

      let positiveText = safeText(positiveEl).replace(/^(liked|positive|pros)[:\s·-]*/i, "");
      let negativeText = safeText(negativeEl).replace(/^(disliked|negative|cons)[:\s·-]*/i, "");

      // Fallback for Booking.com legacy split rows without explicit positive/negative classes
      if (!positiveText && !negativeText) {
        const rows = Array.from(card.querySelectorAll(".c-review__row"));
        for (const row of rows) {
          const rowBody = safeText(row.querySelector(".c-review__body") || row);
          const rowHtml = (row.innerHTML || "").toLowerCase();
          if (!rowBody) continue;
          if (rowHtml.includes("negative") || rowHtml.includes("dislike") || rowHtml.includes("sad")) {
            negativeText = negativeText ? `${negativeText} ${rowBody}` : rowBody;
          } else {
            positiveText = positiveText ? `${positiveText} ${rowBody}` : rowBody;
          }
        }
      }

      // Rating extraction: prefer aria-label or element text
      let rating = null;
      if (ratingEl) {
        const ratingRaw =
          ratingEl.getAttribute?.("aria-label") ||
          ratingEl.getAttribute?.("content") ||
          safeText(ratingEl);
        rating = parseRatingNumber(ratingRaw, 10);
      }

      let author = safeText(authorEl);
      // Trim trailing country if avatar block concatenated "John Doe United States"
      if (authorEl?.children?.length > 1) {
        const firstChildText = safeText(authorEl.children[0]);
        if (firstChildText && firstChildText.length >= 2) {
          author = firstChildText;
        }
      }

      const date = safeText(dateEl).replace(/^reviewed[:\s]*/i, "");
      const title = safeText(titleEl);
      const roomType = safeText(roomEl);

      // General fallback text if neither positive nor negative text was extracted
      let text = "";
      if (!positiveText && !negativeText) {
        const bodyEl = queryFirst(card, ['[data-testid="review-text"]', ".c-review__body", "p"]);
        text = safeText(bodyEl) || title;
      } else if (title && !positiveText.includes(title) && !negativeText.includes(title)) {
        text = title;
      }

      if (!positiveText && !negativeText && !text && rating === null) {
        continue;
      }

      reviews.push({
        reviewId: card.getAttribute?.("data-review-id") || card.getAttribute?.("id") || "",
        author: author || "Guest",
        date,
        rating,
        ratingScale: 10,
        positiveText,
        negativeText,
        text,
        roomType,
      });
    }

    return reviews;
  }

  /* ------------------------------------------------------------------
   * Platform 2: Airbnb Scraper
   * ------------------------------------------------------------------ */
  function scrapeAirbnbPage(doc) {
    // Prefer the open Reviews modal if present, otherwise scan the whole document
    const modal = doc.querySelector('[role="dialog"]');
    const searchRoot = modal || doc;

    const cards = queryAllFirstMatch(searchRoot, [
      "[data-review-id]",
      '[data-testid="pdp-reviews-modal-scrollable-panel"] [role="listitem"]',
      'div[role="listitem"][aria-label*="review" i]',
      '[itemprop="review"]',
    ]);

    const listingRoom = extractPropertyName(doc, "airbnb");
    const reviews = [];

    for (const card of cards) {
      const authorEl = queryFirst(card, ["h2", "h3", '[data-testid="review-author"]', '[itemprop="author"]']);
      const dateEl = queryFirst(card, [
        "time",
        'li[aria-label*="202"]',
        '[data-testid="review-date"]',
      ]);

      // Extract star rating from aria-label (e.g., "Rating, 5 stars") or SVG count
      let rating = null;
      const ratingEl = queryFirst(card, [
        '[aria-label*="star" i]',
        '[aria-label*="Rating" i]',
        '[role="img"][aria-label]',
      ]);
      if (ratingEl) {
        rating = parseRatingNumber(ratingEl.getAttribute("aria-label"), 5);
      }

      // Extract date from short metadata spans if <time> wasn't found
      let date = safeText(dateEl);
      if (!date) {
        const metaCandidates = Array.from(card.querySelectorAll("div, span, li"))
          .map((n) => safeText(n))
          .filter(
            (t) =>
              t.length >= 4 &&
              t.length <= 40 &&
              /(\b20\d{2}\b|\bago\b|\bweek|\bmonth|\bday|\bjan|\bfeb|\bmar|\bapr|\bmay|\bjun|\bjul|\baug|\bsep|\boct|\bnov|\bdec)/i.test(
                t
              )
          );
        if (metaCandidates.length > 0) {
          date = metaCandidates[0];
        }
      }

      // Review body: pick longest meaningful text span/paragraph not equal to author/date
      const author = safeText(authorEl) || "Guest";
      const textCandidates = Array.from(card.querySelectorAll("span, p, div"))
        .filter((el) => el.children.length === 0 || el.tagName === "P")
        .map((el) => safeText(el))
        .filter(
          (t) =>
            t.length >= 15 &&
            t !== author &&
            t !== date &&
            !/^show more$/i.test(t) &&
            !/^rating,?\s*\d/i.test(t)
        );

      // Deduplicate nested spans by keeping the longest non-redundant string
      textCandidates.sort((a, b) => b.length - a.length);
      const bodyText = textCandidates[0] || "";

      if (!bodyText && rating === null) continue;

      reviews.push({
        reviewId: card.getAttribute?.("data-review-id") || card.getAttribute?.("id") || "",
        author,
        date,
        rating,
        ratingScale: 5,
        positiveText: "",
        negativeText: "",
        text: bodyText,
        roomType: listingRoom || "",
      });
    }

    return reviews;
  }

  /* ------------------------------------------------------------------
   * Platform 3: Google Travel & Google Maps Reviews Scraper
   * ------------------------------------------------------------------ */
  function expandGoogleMoreButtons(root) {
    try {
      const moreButtons = root.querySelectorAll(
        'button[aria-label*="See more" i], button[aria-expanded="false"], button.w8nwRe'
      );
      for (const btn of moreButtons) {
        const label = normalizeSpace(btn.textContent || btn.getAttribute("aria-label") || "");
        if (/^(more|see more|read more)$/i.test(label)) {
          btn.click();
        }
      }
    } catch {
      // Non-critical
    }
  }

  function scrapeGooglePage(doc) {
    expandGoogleMoreButtons(doc);

    const cards = queryAllFirstMatch(doc, [
      "[data-review-id]",
      "div.jftiEf",
      "div.Svr5cf",
      '[itemprop="review"]',
    ]);

    const propertyTitle = extractPropertyName(doc, "google");
    const reviews = [];

    for (const card of cards) {
      const authorEl = queryFirst(card, [
        ".d4r55",
        ".DHIhE",
        'a[href*="/contrib/"]',
        '[itemprop="author"]',
        "button[aria-label] > div",
      ]);

      const dateEl = queryFirst(card, [".rsqaWe", ".iUtr1", "time"]);

      const ratingEl = queryFirst(card, [
        '[aria-label*="star" i]',
        '[aria-label*="/5"]',
        'span[role="img"][aria-label]',
      ]);

      const textEl = queryFirst(card, [
        ".wiI7pd",
        ".K7oBsc",
        ".MyEned",
        '[data-expandable-section]',
        "span[lang]",
        "p",
      ]);

      let rating = null;
      if (ratingEl) {
        const raw = ratingEl.getAttribute("aria-label") || safeText(ratingEl);
        rating = parseRatingNumber(raw, 5);
      }

      const author = safeText(authorEl) || "Google Reviewer";
      const date = safeText(dateEl);
      const text = safeText(textEl);

      if (!text && rating === null) continue;

      reviews.push({
        reviewId: card.getAttribute?.("data-review-id") || card.getAttribute?.("id") || "",
        author,
        date,
        rating,
        ratingScale: 5,
        positiveText: "",
        negativeText: "",
        text,
        roomType: propertyTitle || "",
      });
    }

    return reviews;
  }

  /* ------------------------------------------------------------------
   * Tier-3 Resilient Generic / Schema.org Fallback (Phase 6)
   * ------------------------------------------------------------------ */
  function scrapeGenericFallback(doc) {
    const cards = queryAllFirstMatch(doc, [
      '[itemprop="review"]',
      '[itemtype*="Review" i]',
      'article[aria-label*="review" i]',
      '[role="article"]',
      ".review-card",
      ".review",
    ]);

    const reviews = [];
    for (const card of cards) {
      const author = safeText(queryFirst(card, ['[itemprop="author"]', ".author", "h3", "h4"])) || "Guest";
      const date = safeText(queryFirst(card, ["time", '[itemprop="datePublished"]', ".date"]));
      const ratingNode = queryFirst(card, [
        '[itemprop="ratingValue"]',
        '[aria-label*="star" i]',
        '[aria-label*="score" i]',
        ".rating",
      ]);
      const ratingRaw =
        ratingNode?.getAttribute?.("content") ||
        ratingNode?.getAttribute?.("aria-label") ||
        safeText(ratingNode);
      const rating = parseRatingNumber(ratingRaw, 10);

      const bodyNode = queryFirst(card, ['[itemprop="reviewBody"]', "p", ".review-text", ".comment"]);
      const text = safeText(bodyNode) || safeText(card).slice(0, 600);

      if (text.length < 10 && rating === null) continue;

      reviews.push({
        author,
        date,
        rating,
        ratingScale: rating !== null && rating <= 5 ? 5 : 10,
        positiveText: "",
        negativeText: "",
        text,
        roomType: "",
      });
    }
    return reviews;
  }

  function scrapeCurrentDom(doc, platform) {
    let items = [];
    if (platform === "booking") {
      items = scrapeBookingPage(doc);
    } else if (platform === "airbnb") {
      items = scrapeAirbnbPage(doc);
    } else if (platform === "google") {
      items = scrapeGooglePage(doc);
    }

    // Phase 6 resilience: if primary platform selectors yielded 0 results, fall back to schema/heuristic scraper
    if (items.length === 0) {
      items = scrapeGenericFallback(doc);
    }
    return items;
  }

  /* ------------------------------------------------------------------
   * Multi-Page / Auto-Scroll Pagination Engine (Phase 2.3)
   * ------------------------------------------------------------------ */
  function waitForDomChange(targetNode, timeoutMs = 4500) {
    return new Promise((resolve) => {
      let settled = false;
      let idleTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        observer.disconnect();
        resolve();
      };

      const observer = new MutationObserver(() => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(finish, 600);
      });

      try {
        observer.observe(targetNode || document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      } catch {
        // Fallback to simple timeout
      }

      const hardTimer = setTimeout(finish, timeoutMs);
    });
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function findNextPageButton(doc, platform) {
    const selectors =
      platform === "booking"
        ? [
            'button[aria-label*="Next page" i]:not([disabled])',
            'a[aria-label*="Next page" i]',
            '[data-testid="pagination-next-button"]:not([disabled])',
            "a.pagenext:not(.bui-pagination__link--disabled)",
            'nav[aria-label*="Pagination" i] button[aria-label*="Next" i]:not([disabled])',
          ]
        : [
            'button[aria-label*="Next" i]:not([disabled])',
            'button[data-testid="show-more-reviews-button"]:not([disabled])',
          ];

    for (const sel of selectors) {
      const btn = doc.querySelector(sel);
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        return btn;
      }
    }

    // Fallback: look for visible button whose text is "Show more reviews"
    const buttons = Array.from(doc.querySelectorAll("button"));
    return (
      buttons.find(
        (b) =>
          !b.disabled &&
          b.getAttribute("aria-disabled") !== "true" &&
          /^(next page|show more reviews|load more reviews)$/i.test(safeText(b))
      ) || null
    );
  }

  function findScrollableContainer(doc, platform) {
    if (platform === "airbnb") {
      const modalPanel = queryFirst(doc, [
        '[data-testid="pdp-reviews-modal-scrollable-panel"]',
        '[role="dialog"] div[style*="overflow"]',
        '[role="dialog"]',
      ]);
      if (modalPanel) return modalPanel;
    }
    if (platform === "google") {
      const feed = queryFirst(doc, [
        'div[role="feed"]',
        "div.m6QErb.DxyBCb",
        "div.m6QErb",
      ]);
      if (feed) return feed;
    }
    return doc.scrollingElement || doc.documentElement || doc.body;
  }

  function sendProgress(payload) {
    try {
      if (globalScope.chrome?.runtime?.sendMessage) {
        const maybePromise = globalScope.chrome.runtime.sendMessage({
          action: "SCRAPE_PROGRESS",
          ...payload,
        });
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
      }
    } catch {
      // Side panel might have closed; ignore
    }
  }

  async function scrapeReviewsOrchestrator(options = {}) {
    cancelRequested = false;
    const doc = globalScope.document;
    const url = globalScope.location ? globalScope.location.href : "";
    const platform = detectPlatform(url);
    const propertyName = extractPropertyName(doc, platform);
    const mode = options.mode === "multipage" ? "multipage" : "current";
    const maxPages = Math.max(1, Math.min(20, Number(options.maxPages) || 5));

    const collected = [];
    const seen = new Set();

    const addBatch = (batch) => {
      let added = 0;
      for (const item of batch) {
        const fp = buildFingerprint(item);
        if (!seen.has(fp)) {
          seen.add(fp);
          collected.push(item);
          added += 1;
        }
      }
      return added;
    };

    // Page 1
    addBatch(scrapeCurrentDom(doc, platform));
    let pagesScraped = 1;

    sendProgress({
      page: pagesScraped,
      maxPages: mode === "multipage" ? maxPages : 1,
      collectedCount: collected.length,
      status: `Collected ${collected.length} review(s) from page 1`,
    });

    if (mode === "multipage" && maxPages > 1) {
      for (let page = 2; page <= maxPages; page++) {
        if (cancelRequested) break;

        let advanced = false;
        const nextBtn = findNextPageButton(doc, platform);

        if (nextBtn) {
          sendProgress({
            page,
            maxPages,
            collectedCount: collected.length,
            status: `Loading page ${page} of ${maxPages}...`,
          });
          nextBtn.scrollIntoView?.({ behavior: "instant", block: "center" });
          nextBtn.click();
          await waitForDomChange(doc.body, 4500);
          await delay(350);
          advanced = true;
        } else {
          // Auto-scroll strategy for Airbnb modal & Google infinite scroll feeds
          const container = findScrollableContainer(doc, platform);
          if (container) {
            const prevHeight = container.scrollHeight || 0;
            const prevTop = container.scrollTop || 0;
            sendProgress({
              page,
              maxPages,
              collectedCount: collected.length,
              status: `Scrolling to load batch ${page} of ${maxPages}...`,
            });
            if (container === doc.scrollingElement || container === doc.documentElement) {
              globalScope.scrollTo?.(0, container.scrollHeight);
            } else {
              container.scrollTop = container.scrollHeight;
            }
            await waitForDomChange(container, 3200);
            await delay(400);
            const grew = (container.scrollHeight || 0) > prevHeight || (container.scrollTop || 0) > prevTop;
            advanced = grew;
          }
        }

        if (cancelRequested) break;

        const newlyAdded = addBatch(scrapeCurrentDom(doc, platform));
        pagesScraped = page;

        sendProgress({
          page: pagesScraped,
          maxPages,
          collectedCount: collected.length,
          status: `Collected ${collected.length} review(s) (${pagesScraped}/${maxPages} pages)`,
        });

        if (!advanced || newlyAdded === 0) {
          break;
        }
      }
    }

    return {
      ok: true,
      platform,
      propertyName,
      url,
      pagesScraped,
      cancelled: cancelRequested,
      reviews: collected,
    };
  }

  /* ------------------------------------------------------------------
   * Fill Drafted Reply into Live Page Composer (Host Dashboards)
   * ------------------------------------------------------------------ */
  function setNativeInputValue(inputEl, text) {
    if (!inputEl) return false;
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      const proto =
        inputEl.tagName === "TEXTAREA"
          ? globalScope.HTMLTextAreaElement?.prototype
          : globalScope.HTMLInputElement?.prototype;
      const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
      if (descriptor && typeof descriptor.set === "function") {
        descriptor.set.call(inputEl, text);
      } else {
        inputEl.value = text;
      }
      inputEl.focus?.();
      if (typeof globalScope.Event === "function") {
        inputEl.dispatchEvent?.(new globalScope.Event("input", { bubbles: true }));
        inputEl.dispatchEvent?.(new globalScope.Event("change", { bubbles: true }));
      }
      return true;
    }

    if (inputEl.getAttribute?.("contenteditable") === "true" || inputEl.isContentEditable) {
      inputEl.focus?.();
      inputEl.textContent = text;
      if (typeof globalScope.Event === "function") {
        inputEl.dispatchEvent?.(new globalScope.Event("input", { bubbles: true }));
      }
      return true;
    }

    return false;
  }

  function findMatchingReviewCard(doc, review) {
    if (!doc || !review) return null;

    // 1. Direct match via data-review-id or element id
    if (review.reviewId) {
      const byAttr = doc.querySelector(`[data-review-id="${review.reviewId.replace(/"/g, '\\"')}"]`);
      if (byAttr) return byAttr;
      const byId = doc.getElementById?.(review.reviewId);
      if (byId) return byId;
    }

    // 2. Match across common review card containers by author + text snippet
    const cards = queryAllFirstMatch(doc, [
      '[data-testid="review-card"]',
      '[data-testid="review-card-wrapper"]',
      "[data-review-id]",
      "li.review_list_new_item_block",
      ".c-review-block",
      "div.jftiEf",
      "div.Svr5cf",
      '[itemprop="review"]',
      '[role="article"]',
    ]);

    const snippet = normalizeSpace(review.positiveText || review.negativeText || review.text || "")
      .toLowerCase()
      .slice(0, 48);
    const authorNorm = normalizeSpace(review.author || "").toLowerCase();

    for (const card of cards) {
      const cardText = safeText(card).toLowerCase();
      if (snippet && snippet.length >= 10 && cardText.includes(snippet)) {
        return card;
      }
      if (authorNorm && authorNorm !== "guest" && authorNorm !== "google reviewer" && cardText.includes(authorNorm)) {
        return card;
      }
    }

    return null;
  }

  function findReplyComposer(root) {
    if (!root) return null;
    return queryFirst(root, [
      'textarea[aria-label*="reply" i]',
      'textarea[aria-label*="response" i]',
      'textarea[placeholder*="reply" i]',
      'textarea[placeholder*="respond" i]',
      'textarea[placeholder*="response" i]',
      "textarea",
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"]',
    ]);
  }

  function findOpenReplyButton(root) {
    if (!root) return null;
    const buttons = Array.from(root.querySelectorAll("button, a"));
    return (
      buttons.find((btn) => {
        if (btn.disabled) return false;
        const label = normalizeSpace(
          `${btn.textContent || ""} ${btn.getAttribute?.("aria-label") || ""}`
        );
        return /\b(reply|respond|write a response|public response|leave a response)\b/i.test(label);
      }) || null
    );
  }

  async function fillReviewReplyOnPage({ review, replyText }) {
    const doc = globalScope.document;
    const text = String(replyText || "").trim();
    if (!text) {
      return { ok: false, error: "Reply text is empty." };
    }

    const card = findMatchingReviewCard(doc, review);
    let composer = card ? findReplyComposer(card) : null;

    // If composer is collapsed behind a "Reply" button inside the card, click it first
    if (!composer && card) {
      const replyBtn = findOpenReplyButton(card);
      if (replyBtn) {
        replyBtn.scrollIntoView?.({ behavior: "smooth", block: "center" });
        replyBtn.click();
        await delay(450);
        composer =
          findReplyComposer(card) ||
          findReplyComposer(doc.querySelector('[role="dialog"]')) ||
          findReplyComposer(doc);
      }
    }

    // Fallback: check if user already manually opened a reply dialog/textarea on the page
    if (!composer) {
      composer = findReplyComposer(doc.querySelector('[role="dialog"]')) || findReplyComposer(doc);
    }

    if (!composer) {
      return {
        ok: false,
        error:
          "No reply input box found on this page. Public listing pages don't expose host reply boxes — use Copy Reply or open Booking.com Extranet / Airbnb Host / Google Business Profile.",
      };
    }

    composer.scrollIntoView?.({ behavior: "smooth", block: "center" });
    const filled = setNativeInputValue(composer, text);
    if (!filled) {
      return { ok: false, error: "Could not write into the detected reply box. Please use Copy Reply." };
    }

    return {
      ok: true,
      method: composer.tagName === "TEXTAREA" ? "textarea" : "contenteditable",
    };
  }

  /* ------------------------------------------------------------------
   * Chrome Runtime Message Listener
   * ------------------------------------------------------------------ */
  if (globalScope.chrome?.runtime?.onMessage) {
    globalScope.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object") return false;

      if (message.action === "PING") {
        const url = globalScope.location?.href || "";
        const platform = detectPlatform(url);
        sendResponse({
          ok: true,
          platform,
          propertyName: extractPropertyName(globalScope.document, platform),
          url,
        });
        return false;
      }

      if (message.action === "GET_PAGE_INFO") {
        const url = globalScope.location?.href || "";
        const platform = detectPlatform(url);
        const visibleReviews = scrapeCurrentDom(globalScope.document, platform);
        sendResponse({
          ok: true,
          platform,
          propertyName: extractPropertyName(globalScope.document, platform),
          url,
          visibleReviewCount: visibleReviews.length,
        });
        return false;
      }

      if (message.action === "STOP_SCRAPE") {
        cancelRequested = true;
        sendResponse({ ok: true });
        return false;
      }

      if (message.action === "FILL_REVIEW_REPLY") {
        fillReviewReplyOnPage({
          review: message.review,
          replyText: message.replyText,
        })
          .then((result) => sendResponse(result))
          .catch((err) =>
            sendResponse({
              ok: false,
              error: err?.message || "Failed to insert reply into the page.",
            })
          );
        return true;
      }

      if (message.action === "SCRAPE_REVIEWS") {
        scrapeReviewsOrchestrator(message.options || {})
          .then((result) => sendResponse(result))
          .catch((err) =>
            sendResponse({
              ok: false,
              error: err?.message || "Failed to scrape reviews from this page.",
            })
          );
        return true; // keep message channel open for async response
      }

      return false;
    });
  }

  // Expose helpers for automated unit/DOM testing
  const exportedApi = {
    detectPlatform,
    extractPropertyName,
    parseRatingNumber,
    scrapeBookingPage,
    scrapeAirbnbPage,
    scrapeGooglePage,
    scrapeGenericFallback,
    scrapeCurrentDom,
    scrapeReviewsOrchestrator,
    fillReviewReplyOnPage,
  };

  globalScope.__HostInsightScraper = exportedApi;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportedApi;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
