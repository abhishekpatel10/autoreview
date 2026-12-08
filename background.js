import { ACTIONS } from "./src/shared/constants.js";
import {
  analyzeReviews,
  generateBatchReplies,
  generateReviewReply,
  listGeminiModels,
  testProviderConnection,
} from "./src/shared/ai-client.js";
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
} from "./src/shared/storage.js";

/**
 * Enable opening the Side Panel directly when the user clicks the extension icon.
 */
function configureSidePanelBehavior() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
      // Ignore if unsupported in an older Chrome build
    });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});

chrome.runtime.onStartup?.addListener(() => {
  configureSidePanelBehavior();
});

configureSidePanelBehavior();

/**
 * Central async message handler for Side Panel, Options Page, and Report Viewer.
 */
async function handleMessage(message) {
  switch (message.action) {
    case ACTIONS.ANALYZE: {
      const reviews = Array.isArray(message.data) ? message.data : [];
      const meta = message.meta || {};
      const settings = await loadSettings();

      const result = await analyzeReviews({
        reviews,
        meta,
        settings,
      });

      const report = {
        id: createReportId(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        propertyName: meta.propertyName || "Property Review Analysis",
        platform: meta.platform || "unknown",
        url: meta.url || "",
        pagesScraped: meta.pagesScraped || 1,
        analysis: result.analysis,
        meta: result.meta,
        // Keep scraped reviews capped at 500 in local storage cache so storage quota stays healthy
        reviews: reviews.slice(0, 500),
        checklistState: {
          checked: [],
          customItems: [],
        },
        replies: {},
      };

      await saveReport(report);
      return { ok: true, report };
    }

    case ACTIONS.GENERATE_REPLY: {
      const settings = await loadSettings();
      const result = await generateReviewReply({
        review: message.review,
        meta: message.meta || {},
        options: message.options || {},
        settings,
      });

      if (message.reportId && message.reviewIndex !== undefined) {
        const entry = {
          text: result.reply,
          detectedLanguage: result.detected_language,
          tone: result.tone,
          status: "draft",
          updatedAt: new Date().toISOString(),
        };
        await updateReportReplies(message.reportId, { [String(message.reviewIndex)]: entry });
      }
      return { ok: true, result };
    }

    case ACTIONS.GENERATE_BATCH_REPLIES: {
      const settings = await loadSettings();
      const result = await generateBatchReplies({
        reviews: message.reviews || [],
        meta: message.meta || {},
        options: message.options || {},
        settings,
      });

      if (message.reportId && Array.isArray(result.replies)) {
        const patch = {};
        const now = new Date().toISOString();
        for (const item of result.replies) {
          patch[String(item.index)] = {
            text: item.reply,
            detectedLanguage: item.detected_language,
            tone: result.tone,
            status: "draft",
            updatedAt: now,
          };
        }
        await updateReportReplies(message.reportId, patch);
      }
      return { ok: true, result };
    }

    case ACTIONS.SAVE_REPORT_REPLIES: {
      const updated = await updateReportReplies(message.reportId, message.replies || {});
      if (!updated) {
        return { ok: false, error: "Report not found." };
      }
      return { ok: true, report: updated };
    }

    case ACTIONS.TEST_CONNECTION: {
      const settingsToTest = message.settings || (await loadSettings());
      const res = await testProviderConnection({ settings: settingsToTest });
      return { ok: true, result: res };
    }

    case ACTIONS.LIST_MODELS: {
      const apiKey = message.apiKey || (await loadSettings()).geminiApiKey;
      const models = await listGeminiModels({ apiKey });
      return { ok: true, models };
    }

    case ACTIONS.GET_SETTINGS: {
      const settings = await loadSettings();
      return { ok: true, settings };
    }

    case ACTIONS.SAVE_SETTINGS: {
      const saved = await saveSettings(message.settings || {});
      return { ok: true, settings: saved };
    }

    case ACTIONS.GET_REPORTS: {
      const reports = await loadReports();
      return { ok: true, reports };
    }

    case ACTIONS.GET_REPORT_BY_ID: {
      const report = await getReportById(message.reportId);
      if (!report) {
        return { ok: false, error: "Report not found in local storage." };
      }
      return { ok: true, report };
    }

    case ACTIONS.UPDATE_CHECKLIST: {
      const updated = await updateReportChecklist(
        message.reportId,
        message.checked,
        message.customItems
      );
      if (!updated) {
        return { ok: false, error: "Report not found." };
      }
      return { ok: true, report: updated };
    }

    case ACTIONS.DELETE_REPORT: {
      const reports = await deleteReport(message.reportId);
      return { ok: true, reports };
    }

    case ACTIONS.CLEAR_REPORTS: {
      await clearAllReports();
      return { ok: true, reports: [] };
    }

    default:
      return null;
  }
}

const HANDLED_ACTIONS = new Set([
  ACTIONS.ANALYZE,
  ACTIONS.GENERATE_REPLY,
  ACTIONS.GENERATE_BATCH_REPLIES,
  ACTIONS.SAVE_REPORT_REPLIES,
  ACTIONS.TEST_CONNECTION,
  ACTIONS.LIST_MODELS,
  ACTIONS.GET_SETTINGS,
  ACTIONS.SAVE_SETTINGS,
  ACTIONS.GET_REPORTS,
  ACTIONS.GET_REPORT_BY_ID,
  ACTIONS.UPDATE_CHECKLIST,
  ACTIONS.DELETE_REPORT,
  ACTIONS.CLEAR_REPORTS,
]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object" || !HANDLED_ACTIONS.has(message.action)) {
    return false;
  }

  handleMessage(message)
    .then((response) => {
      sendResponse(response ?? { ok: false, error: "Empty response from background service worker." });
    })
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || "An unexpected error occurred in the background service worker.",
      });
    });

  return true;
});
