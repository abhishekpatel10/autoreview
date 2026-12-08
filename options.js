import {
  ACTIONS,
  GEMINI_MODELS,
  NVIDIA_MODELS,
  PROVIDERS,
  REPLY_TONES,
} from "./src/shared/constants.js";

let selectedProvider = PROVIDERS.GEMINI;

const el = {
  form: document.getElementById("settingsForm"),
  statusAlert: document.getElementById("statusAlert"),
  cardGemini: document.getElementById("cardGemini"),
  cardNvidia: document.getElementById("cardNvidia"),
  geminiFields: document.getElementById("geminiFields"),
  nvidiaFields: document.getElementById("nvidiaFields"),
  geminiApiKey: document.getElementById("geminiApiKey"),
  geminiModel: document.getElementById("geminiModel"),
  btnFetchModels: document.getElementById("btnFetchModels"),
  toggleGeminiKey: document.getElementById("toggleGeminiKey"),
  nvidiaApiKey: document.getElementById("nvidiaApiKey"),
  nvidiaModel: document.getElementById("nvidiaModel"),
  toggleNvidiaKey: document.getElementById("toggleNvidiaKey"),
  customModel: document.getElementById("customModel"),
  outputLanguage: document.getElementById("outputLanguage"),
  defaultScrapeMode: document.getElementById("defaultScrapeMode"),
  defaultMaxPages: document.getElementById("defaultMaxPages"),
  defaultReplyTone: document.getElementById("defaultReplyTone"),
  defaultReplyLanguage: document.getElementById("defaultReplyLanguage"),
  replySignature: document.getElementById("replySignature"),
  btnSave: document.getElementById("btnSave"),
  btnTest: document.getElementById("btnTest"),
  testSpinner: document.getElementById("testSpinner"),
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

function showAlert(type, message) {
  el.statusAlert.className = `alert alert-${type}`;
  el.statusAlert.textContent = message;
  el.statusAlert.classList.remove("hidden");
}

function populateModels(selectEl, models, selectedId = "") {
  selectEl.innerHTML = "";
  for (const m of models) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label;
    selectEl.appendChild(opt);
  }
  if (selectedId) {
    const exists = models.some((m) => m.id === selectedId);
    if (!exists) {
      const customOpt = document.createElement("option");
      customOpt.value = selectedId;
      customOpt.textContent = `${selectedId} (Saved)`;
      selectEl.appendChild(customOpt);
    }
    selectEl.value = selectedId;
  }
}

function setProvider(provider) {
  selectedProvider = provider === PROVIDERS.NVIDIA ? PROVIDERS.NVIDIA : PROVIDERS.GEMINI;
  const isGemini = selectedProvider === PROVIDERS.GEMINI;

  el.cardGemini.classList.toggle("selected", isGemini);
  el.cardNvidia.classList.toggle("selected", !isGemini);
  el.geminiFields.classList.toggle("hidden", !isGemini);
  el.nvidiaFields.classList.toggle("hidden", isGemini);
}

function readFormValues() {
  return {
    provider: selectedProvider,
    geminiApiKey: el.geminiApiKey.value.trim(),
    geminiModel: el.geminiModel.value,
    nvidiaApiKey: el.nvidiaApiKey.value.trim(),
    nvidiaModel: el.nvidiaModel.value,
    customModel: el.customModel.value.trim(),
    outputLanguage: el.outputLanguage.value || "English",
    defaultScrapeMode: el.defaultScrapeMode.value === "multipage" ? "multipage" : "current",
    defaultMaxPages: Number(el.defaultMaxPages.value) || 5,
    defaultReplyTone: el.defaultReplyTone.value || "warm_professional",
    defaultReplyLanguage: el.defaultReplyLanguage.value || "auto",
    replySignature: el.replySignature.value.trim(),
  };
}

function setupPasswordToggle(inputEl, btnEl) {
  btnEl.addEventListener("click", () => {
    const showing = inputEl.type === "text";
    inputEl.type = showing ? "password" : "text";
    btnEl.textContent = showing ? "Show" : "Hide";
  });
}

async function init() {
  populateModels(el.geminiModel, GEMINI_MODELS);
  populateModels(el.nvidiaModel, NVIDIA_MODELS);
  populateModels(el.defaultReplyTone, REPLY_TONES);
  setupPasswordToggle(el.geminiApiKey, el.toggleGeminiKey);
  setupPasswordToggle(el.nvidiaApiKey, el.toggleNvidiaKey);

  const res = await sendRuntimeMessage({ action: ACTIONS.GET_SETTINGS });
  if (res?.ok && res.settings) {
    const s = res.settings;
    setProvider(s.provider);
    el.geminiApiKey.value = s.geminiApiKey || "";
    populateModels(el.geminiModel, GEMINI_MODELS, s.geminiModel || GEMINI_MODELS[0].id);
    el.nvidiaApiKey.value = s.nvidiaApiKey || "";
    populateModels(el.nvidiaModel, NVIDIA_MODELS, s.nvidiaModel || NVIDIA_MODELS[0].id);
    el.customModel.value = s.customModel || "";
    el.outputLanguage.value = s.outputLanguage || "English";
    el.defaultScrapeMode.value = s.defaultScrapeMode || "current";
    el.defaultMaxPages.value = String(s.defaultMaxPages || 5);
    el.defaultReplyTone.value = s.defaultReplyTone || "warm_professional";
    el.defaultReplyLanguage.value = s.defaultReplyLanguage || "auto";
    el.replySignature.value = s.replySignature || "";
  }
}

for (const card of [el.cardGemini, el.cardNvidia]) {
  card.addEventListener("click", () => setProvider(card.dataset.provider));
  card.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" || evt.key === " ") {
      evt.preventDefault();
      setProvider(card.dataset.provider);
    }
  });
}

el.form.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  el.btnSave.disabled = true;
  try {
    const payload = readFormValues();
    const res = await sendRuntimeMessage({ action: ACTIONS.SAVE_SETTINGS, settings: payload });
    if (!res?.ok) throw new Error(res?.error || "Failed to save settings.");
    showAlert("success", "Settings saved to Chrome Sync Storage.");
  } catch (err) {
    showAlert("error", err?.message || "Could not save settings.");
  } finally {
    el.btnSave.disabled = false;
  }
});

el.btnFetchModels.addEventListener("click", async () => {
  const apiKey = el.geminiApiKey.value.trim();
  if (!apiKey) {
    showAlert("error", "Paste your Google Gemini API key first, then click Fetch Live.");
    return;
  }
  el.btnFetchModels.disabled = true;
  el.btnFetchModels.textContent = "Loading...";
  try {
    const res = await sendRuntimeMessage({ action: ACTIONS.LIST_MODELS, apiKey });
    if (!res?.ok) throw new Error(res?.error || "Failed to fetch live Gemini models.");
    if (!res.models?.length) {
      showAlert("warning", "No generateContent Gemini models were returned for this API key.");
      return;
    }
    const previous = el.geminiModel.value;
    populateModels(
      el.geminiModel,
      res.models,
      res.models.some((m) => m.id === previous) ? previous : res.models[0].id
    );
    showAlert("success", `Loaded ${res.models.length} live Gemini model(s) from your API key.`);
  } catch (err) {
    showAlert("error", err?.message || "Failed to fetch live models.");
  } finally {
    el.btnFetchModels.disabled = false;
    el.btnFetchModels.textContent = "Fetch Live";
  }
});

el.btnTest.addEventListener("click", async () => {
  el.btnTest.disabled = true;
  el.testSpinner.classList.remove("hidden");
  try {
    const payload = readFormValues();
    const res = await sendRuntimeMessage({ action: ACTIONS.TEST_CONNECTION, settings: payload });
    if (!res?.ok) throw new Error(res?.error || "Connection test failed.");
    showAlert(
      "success",
      `Connection successful! Provider: ${res.result.provider} · Model: ${res.result.model}`
    );
  } catch (err) {
    showAlert("error", err?.message || "Connection test failed.");
  } finally {
    el.btnTest.disabled = false;
    el.testSpinner.classList.add("hidden");
  }
});

init().catch((err) => showAlert("error", err?.message || "Failed to load settings."));
