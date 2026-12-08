import { PROVIDERS } from "./constants.js";
import {
  buildBatchReplyUserPrompt,
  buildReplySystemPrompt,
  buildSingleReplyUserPrompt,
  buildSystemPrompt,
  buildUserPrompt,
  normalizeAnalysisResult,
  normalizeBatchRepliesResult,
  normalizeSingleReplyResult,
  parseJsonFromLLMText,
  prepareReviewsForLLM,
} from "./prompts.js";

const DEFAULT_TIMEOUT_MS = 65000;

async function fetchWithTimeout(url, options, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("The AI request timed out. Try analyzing fewer reviews or switching to a faster model.");
    }
    throw new Error(`Network error while contacting AI provider: ${err?.message || "Unknown error"}`);
  } finally {
    clearTimeout(timer);
  }
}

async function parseErrorResponse(response, providerName) {
  let detail = "";
  try {
    const text = await response.text();
    if (text) {
      try {
        const json = JSON.parse(text);
        detail =
          json?.error?.message ||
          json?.detail ||
          json?.message ||
          text.slice(0, 240);
      } catch {
        detail = text.slice(0, 240);
      }
    }
  } catch {
    // ignore body read error
  }

  if (response.status === 401 || response.status === 403) {
    return `${providerName} rejected your API key (HTTP ${response.status}). Check your API key in Settings.${detail ? ` Details: ${detail}` : ""}`;
  }
  if (response.status === 429) {
    return `${providerName} rate limit or quota exceeded (HTTP 429). Wait a moment and try again.${detail ? ` Details: ${detail}` : ""}`;
  }
  if (response.status === 404) {
    return `${providerName} model not found (HTTP 404). Open Settings and pick a supported model.${detail ? ` Details: ${detail}` : ""}`;
  }
  return `${providerName} API error (HTTP ${response.status})${detail ? `: ${detail}` : ""}`;
}

/**
 * Call Google Gemini generateContent endpoint.
 */
export async function callGemini({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Google Gemini API key is missing. Please add it in HostInsight Settings.");
  }
  const activeModel = (model || "gemini-4-hydrogen").trim().replace(/^models\//, "");
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    activeModel
  )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

  const body = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      response_mime_type: "application/json",
      temperature: 0.2,
    },
  };

  const response = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    timeoutMs,
    fetchImpl
  );

  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, "Google Gemini"));
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n").trim()
    : "";

  if (!text) {
    const blockReason = data?.promptFeedback?.blockReason || candidate?.finishReason;
    throw new Error(
      `Google Gemini returned an empty response${blockReason ? ` (${blockReason})` : ""}.`
    );
  }

  return text;
}

/**
 * Call NVIDIA NIM OpenAI-compatible chat completions endpoint.
 */
export async function callNvidiaNim({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("NVIDIA NIM API key is missing. Please add it in HostInsight Settings.");
  }
  const activeModel = (model || "meta/llama-3.1-70b-instruct").trim();
  const endpoint = "https://integrate.api.nvidia.com/v1/chat/completions";

  const makeBody = (includeResponseFormat) => {
    const payload = {
      model: activeModel,
      temperature: 0.2,
      max_tokens: 2048,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    };
    if (includeResponseFormat) {
      payload.response_format = { type: "json_object" };
    }
    return payload;
  };

  const doRequest = (includeResponseFormat) =>
    fetchWithTimeout(
      endpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify(makeBody(includeResponseFormat)),
      },
      timeoutMs,
      fetchImpl
    );

  let response = await doRequest(true);
  // Some NVIDIA NIM models return HTTP 400/422 if response_format is unsupported; retry once without it.
  if (!response.ok && (response.status === 400 || response.status === 422)) {
    response = await doRequest(false);
  }

  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, "NVIDIA NIM"));
  }

  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("NVIDIA NIM returned an empty response.");
  }

  return text.trim();
}

/**
 * Resolve active provider, API key, and model from settings.
 */
export function resolveActiveConfig(settings) {
  const provider = settings?.provider === PROVIDERS.NVIDIA ? PROVIDERS.NVIDIA : PROVIDERS.GEMINI;
  const customModel = (settings?.customModel || "").trim();

  if (provider === PROVIDERS.NVIDIA) {
    return {
      provider,
      apiKey: (settings?.nvidiaApiKey || "").trim(),
      model: customModel || (settings?.nvidiaModel || "meta/llama-3.1-70b-instruct").trim(),
    };
  }
  return {
    provider,
    apiKey: (settings?.geminiApiKey || "").trim(),
    model: customModel || (settings?.geminiModel || "gemini-4-hydrogen").trim(),
  };
}

/**
 * End-to-end review analysis pipeline.
 */
export async function analyzeReviews({ reviews, meta = {}, settings, fetchImpl = fetch }) {
  if (!Array.isArray(reviews) || reviews.length === 0) {
    throw new Error("No reviews were provided for analysis.");
  }

  const config = resolveActiveConfig(settings);
  const prepared = prepareReviewsForLLM(reviews, config.provider);
  if (prepared.includedCount === 0) {
    throw new Error("None of the scraped reviews contained analyzable text or ratings.");
  }

  const systemPrompt = buildSystemPrompt(settings?.outputLanguage || "English");
  const userPrompt = buildUserPrompt(prepared, meta);

  const rawText =
    config.provider === PROVIDERS.NVIDIA
      ? await callNvidiaNim({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
        })
      : await callGemini({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
        });

  const parsed = parseJsonFromLLMText(rawText);
  const analysis = normalizeAnalysisResult(parsed);

  return {
    analysis,
    meta: {
      provider: config.provider,
      model: config.model,
      totalScraped: reviews.length,
      totalUnique: prepared.totalUnique,
      analyzedCount: prepared.includedCount,
      truncatedCount: prepared.truncatedCount,
      outputLanguage: settings?.outputLanguage || "English",
    },
  };
}

/**
 * Lightweight connection test for the Options page.
 */
export async function testProviderConnection({ settings, fetchImpl = fetch }) {
  const config = resolveActiveConfig(settings);
  const systemPrompt = 'Reply strictly with JSON: {"status":"ok"}';
  const userPrompt = "Ping";

  const rawText =
    config.provider === PROVIDERS.NVIDIA
      ? await callNvidiaNim({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
          timeoutMs: 25000,
        })
      : await callGemini({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
          timeoutMs: 25000,
        });

  const parsed = parseJsonFromLLMText(rawText);
  return {
    ok: true,
    provider: config.provider,
    model: config.model,
    response: parsed,
  };
}

/**
 * Generate a personalized reply for a single guest review.
 */
export async function generateReviewReply({
  review,
  meta = {},
  options = {},
  settings,
  fetchImpl = fetch,
}) {
  if (!review || typeof review !== "object") {
    throw new Error("No review data was provided to draft a reply.");
  }
  const config = resolveActiveConfig(settings);
  const tone = options.tone || settings?.defaultReplyTone || "warm_professional";
  const replyLanguage = options.replyLanguage || settings?.defaultReplyLanguage || "auto";
  const signature =
    options.signature !== undefined ? options.signature : settings?.replySignature || "";

  const systemPrompt = buildReplySystemPrompt({
    tone,
    replyLanguage,
    signature,
    propertyName: meta.propertyName || "",
    isBatch: false,
  });
  const userPrompt = buildSingleReplyUserPrompt(review, meta, options.customInstruction || "");

  const rawText =
    config.provider === PROVIDERS.NVIDIA
      ? await callNvidiaNim({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
          timeoutMs: 45000,
        })
      : await callGemini({
          apiKey: config.apiKey,
          model: config.model,
          systemPrompt,
          userPrompt,
          fetchImpl,
          timeoutMs: 45000,
        });

  const parsed = parseJsonFromLLMText(rawText);
  const normalized = normalizeSingleReplyResult(parsed);
  return {
    ...normalized,
    tone,
    provider: config.provider,
    model: config.model,
  };
}

/**
 * Generate tailored replies for a batch of guest reviews (processes in chunks of 15 for high quality).
 */
export async function generateBatchReplies({
  reviews,
  meta = {},
  options = {},
  settings,
  fetchImpl = fetch,
}) {
  if (!Array.isArray(reviews) || reviews.length === 0) {
    throw new Error("No reviews provided for batch reply generation.");
  }
  const config = resolveActiveConfig(settings);
  const tone = options.tone || settings?.defaultReplyTone || "warm_professional";
  const replyLanguage = options.replyLanguage || settings?.defaultReplyLanguage || "auto";
  const signature =
    options.signature !== undefined ? options.signature : settings?.replySignature || "";

  const systemPrompt = buildReplySystemPrompt({
    tone,
    replyLanguage,
    signature,
    propertyName: meta.propertyName || "",
    isBatch: true,
  });

  const CHUNK_SIZE = 15;
  const maxReviews = Math.min(reviews.length, 45);
  const allReplies = [];

  for (let start = 0; start < maxReviews; start += CHUNK_SIZE) {
    const slice = reviews.slice(start, start + CHUNK_SIZE).map((r, offset) => ({
      ...r,
      __index: r.__index !== undefined ? r.__index : start + offset,
    }));
    const userPrompt = buildBatchReplyUserPrompt(slice, meta, options.customInstruction || "");

    const rawText =
      config.provider === PROVIDERS.NVIDIA
        ? await callNvidiaNim({
            apiKey: config.apiKey,
            model: config.model,
            systemPrompt,
            userPrompt,
            fetchImpl,
            timeoutMs: 65000,
          })
        : await callGemini({
            apiKey: config.apiKey,
            model: config.model,
            systemPrompt,
            userPrompt,
            fetchImpl,
            timeoutMs: 65000,
          });

    const parsed = parseJsonFromLLMText(rawText);
    const normalized = normalizeBatchRepliesResult(parsed);
    allReplies.push(...normalized);
  }

  return {
    replies: allReplies,
    tone,
    provider: config.provider,
    model: config.model,
  };
}

/**
 * Dynamically fetch live Gemini models available to the user's API key.
 */
export async function listGeminiModels({ apiKey, fetchImpl = fetch }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Enter your Google Gemini API key first to fetch available models.");
  }
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(
    apiKey.trim()
  )}`;
  const response = await fetchWithTimeout(endpoint, { method: "GET" }, 20000, fetchImpl);
  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, "Google Gemini"));
  }
  const data = await response.json();
  const rawModels = Array.isArray(data?.models) ? data.models : [];

  return rawModels
    .filter((m) => {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      const id = String(m?.name || "").replace(/^models\//, "");
      return (
        methods.includes("generateContent") &&
        /^gemini-/i.test(id) &&
        !/embedding|imagen|veo|lyria|tts|aqa/i.test(id)
      );
    })
    .map((m) => {
      const id = String(m.name).replace(/^models\//, "");
      const displayName = m.displayName ? `${m.displayName} (${id})` : id;
      return { id, label: displayName };
    });
}
