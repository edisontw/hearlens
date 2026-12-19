import { EdisonQwen3StreamProvider } from "../stt/providers/edison-qwen3-stream.mjs";
import { EdisonLocalAsrProvider } from "../stt/providers/edison-local-asr.mjs?v=20261219-android-q8-sentence1";
import { CAPTURE_MODES, isAndroidPlatform } from "../stt/providers/capture-profile.mjs";
import { CaptionDiagnostics } from "./diagnostics.mjs";

const element = id => document.getElementById(id);
const ui = Object.fromEntries(["connection", "service", "model", "gpu", "retry", "enable",
  "listen", "stop-listen", "shutdown", "activity", "error", "captions", "partial", "empty"]
  .map(id => [id, element(id)]));
const stateNames = { stopped: "已關閉", starting: "啟用中", running: "已啟用",
  stopping: "關閉中", recovering: "復原中", error: "異常" };
let status = null, connected = false, busy = false, provider = null, authenticated = false, settingsSaving = false;
let localUnloadControl = null, unloadingModel = false, asrStatus = null;
const loginPanel = element("login-panel"), loginForm = element("login-form"), passwordInput = element("password");
const loginButton = element("login"), loginMessage = element("login-message"), protectedPanel = element("protected");
const settingsForm = element("settings-form"), languageInput = element("language");
const settingsPassword = element("settings-password"), settingsMessage = element("settings-message");
let languageMode = "zh", captionMode = "live", activeMode = null;
const modeInput = element("caption-mode");
const diagnostics = new CaptionDiagnostics();
const eventNames = { start: "開始", caption: "字幕延遲", interruption: "中斷", stop: "停止", visibility: "頁面狀態" };
function record(type, details = {}) {
  diagnostics.record(type, details);
  const summary = diagnostics.summary();
  element("latency-summary").textContent = summary.count
    ? "延遲樣本 " + summary.count + " 筆，P95 " + summary.p95 + " ms。" : "尚無延遲資料。";
  element("diagnostics").textContent = diagnostics.events.slice(-12).map(event =>
    (event.elapsedMs / 1000).toFixed(1) + "s · " + (eventNames[event.type] || event.type) +
    (event.code ? " · " + event.code : "") + (event.latencyMs !== null ? " · " + event.latencyMs + " ms" : "")
  ).join("\n");
}
function resetDiagnostics() {
  diagnostics.reset();
  element("latency-summary").textContent = "尚無延遲資料。";
  element("diagnostics").textContent = "";
}
let captionState = "idle", activity = "", errorMessage = "", partial = "", transcript = "";
const completeTranscript = [];
const copyTranscript = element("copy-transcript"), downloadTranscript = element("download-transcript");
const transcriptMessage = element("transcript-message");
const transcriptHint = "完整字幕只暫存在本頁。關閉服務、登出或離開頁面前請先存檔。";
let statusRequest = null;

async function request(path, method = "GET", timeout = 15000, body = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { method, credentials: "same-origin", cache: "no-store",
      signal: controller.signal, ...(method === "POST" ? {
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || "服務回應失敗。"); error.status = response.status; throw error; }
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("服務回應逾時。");
    if (error instanceof TypeError) throw new Error("私人服務連線失敗，請確認 HTTPS 連線。");
    throw error;
  } finally { clearTimeout(timer); }
}

function setAuthenticated(value) {
  if (!value) configureLocalUnload(null);
  if (authenticated && !value) {
    discardCapture();
    forgetCaptions();
    status = null;
    asrStatus = null;
    connected = false;
    settingsPassword.value = "";
    languageMode = "zh";
    captionMode = "live";
    activeMode = null;
    resetDiagnostics();
  }
  authenticated = value;
  loginPanel.hidden = value;
  protectedPanel.hidden = !value;
  render();
}

async function loadSettings() {
  try {
    const settings = await request("/api/control/settings");
    if (["zh", "auto", "en"].includes(settings.languageMode)) {
      languageMode = settings.languageMode;
      languageInput.value = languageMode;
    }
    captionMode = ["live", "quality"].includes(settings.captionMode) ? settings.captionMode : "live";
    modeInput.value = captionMode;
    settingsMessage.textContent = "設定會在下次開始字幕時套用。";
  } catch (error) { settingsMessage.textContent = error.message; }
}

function configureLocalUnload(capability, modelId = null) {
  if (!authenticated || !["available", "unavailable"].includes(capability)) {
    localUnloadControl?.container.remove();
    localUnloadControl = null;
    return;
  }
  if (!localUnloadControl) {
    const container = document.createElement("div");
    const button = document.createElement("button");
    const message = document.createElement("p");
    button.type = "button";
    button.className = "secondary";
    button.textContent = "卸載 HearLens 模型";
    message.className = "muted";
    message.setAttribute("role", "status");
    container.append(button, message);
    element("controls-title").parentElement.append(container);
    localUnloadControl = { container, button, message, available: false, modelId: null };
    button.addEventListener("click", async () => {
      if (!localUnloadControl?.available || !ownedModelLoaded() || unloadBusy() || unloadingModel || captionState !== "idle") return;
      unloadingModel = true;
      message.textContent = "正在要求安全卸載模型。";
      render();
      try {
        await request("/api/control/unload-model", "POST", 120000, {
          modelId: localUnloadControl.modelId || (captionMode === "quality" ? "qwen3-asr-1.7b-q8" : "qwen3-asr-0.6b-vllm"),
        });
        if (statusRequest) await statusRequest;
        await refresh();
        message.textContent = "模型已卸載，HearLens 服務狀態維持不變。";
      } catch (error) { message.textContent = error.message; }
      finally { unloadingModel = false; render(); }
    });
  }
  const wasAvailable = localUnloadControl.available;
  localUnloadControl.available = capability === "available";
  localUnloadControl.modelId = ["qwen3-asr-1.7b-q8", "qwen3-asr-0.6b-vllm"].includes(modelId) ? modelId : null;
  if (!localUnloadControl.available && (wasAvailable || !localUnloadControl.message.textContent))
    localUnloadControl.message.textContent = "目前沒有可由此控制程式安全卸載的模型。";
  else if (localUnloadControl.available && !wasAvailable) localUnloadControl.message.textContent = "";
  render();
}

async function checkSession() {
  try {
    const session = await request("/api/auth/session");
    loginButton.disabled = !session.configured;
    if (!session.configured) loginMessage.textContent = "請先在 Windows 執行 Set-HearLensPassword.ps1 設定密碼。";
    else if (!session.authenticated) loginMessage.textContent = "輸入密碼後即可操作服務。";
    const wasAuthenticated = authenticated;
    setAuthenticated(session.authenticated);
    configureLocalUnload(session.authenticated ? session.localModelUnload : null, session.localModelUnloadId);
    if (session.authenticated) {
      if (!wasAuthenticated) await loadSettings();
      await refresh();
    }
  } catch (error) {
    setAuthenticated(false);
    loginButton.disabled = true;
    loginMessage.textContent = error.message;
  }
}

function loadingModel() {
  const qwen = asrStatus?.qwen3_vllm;
  if (qwen?.state === "model_loading") return qwen.model_id === "qwen3-asr-0.6b-vllm" ? "Qwen 0.6B" : "其他 Qwen 模型";
  if (asrStatus?.loading_model_id) return asrStatus.loading_model_id === "qwen3-asr-1.7b-q8" ? "Qwen 1.7B Q8" : "其他 ASR 模型";
  return null;
}

function unloadBusy() {
  return Boolean(captionState !== "idle" || loadingModel() || asrStatus?.status === "busy" || status?.activeStreams > 0 || status?.dependencies?.queueActive > 0 || (status?.state === "running" && !asrStatus));
}
function ownedModelLoaded() {
  const deps = status?.dependencies;
  if (!connected || !deps) return false;
  return localUnloadControl?.modelId === "qwen3-asr-1.7b-q8" ? deps.qualityModelLoaded === true :
    localUnloadControl?.modelId === "qwen3-asr-0.6b-vllm" && deps.modelLoaded === true;
}
function competingModel(mode) {
  const deps = status?.dependencies;
  if (!connected || !deps) return null;
  if (mode === "quality") return !deps.qualityModelLoaded && deps.modelLoaded ? "Qwen 0.6B" : null;
  return !deps.modelLoaded && deps.qualityModelLoaded ? "Qwen 1.7B Q8" : null;
}
function render() {
  const running = connected && status?.state === "running";
  const deps = status?.dependencies;
  ui.connection.textContent = connected ? "已連線" : "未連線";
  ui.service.textContent = connected ? (stateNames[status?.state] || "未知") : "無法查詢";
  const quality = (activeMode || captionMode) === "quality";
  const loaded = quality ? deps?.qualityModelLoaded : deps?.modelLoaded;
  const available = quality ? deps?.qualityModelAvailable : deps?.modelAvailable;
  const modelName = quality ? "Qwen 1.7B Q8" : "Qwen 0.6B";
  const blocker = competingModel(quality ? "quality" : "live");
  const loading = loadingModel(), unknown = running && !asrStatus;
  ui.model.textContent = !connected ? "無法查詢" : unknown ? "模型狀態無法確認" :
    loading === modelName ? modelName + " 載入中" : loading ? modelName + " 等待 " + loading + " 載入完成" :
    loaded ? modelName + (asrStatus?.status === "busy" && quality ? " 辨識中" : " 已載入") :
    blocker ? modelName + " 等待 " + blocker + " 釋放" : available ? modelName + " 可載入" : "尚未就緒";
  element("mode-description").textContent = quality
    ? "使用 Edison Qwen3-ASR 1.7B Q8 分段辨識" : "使用 Edison Qwen3-ASR 0.6B 即時串流";
  const gpu = deps?.gpu;
  ui.gpu.textContent = !connected ? "無法查詢" : gpu?.available ?
    gpu.name + (gpu.freeMiB != null ? " · 可用 " + Math.round(gpu.freeMiB) + " MiB" : "") : "尚未就緒";
  if (localUnloadControl) localUnloadControl.button.disabled = !localUnloadControl.available || !connected ||
    !["running", "stopped"].includes(status?.state) || (!localUnloadControl.modelId && !running) ||
    busy || settingsSaving || unloadingModel || !ownedModelLoaded() || unloadBusy() || captionState !== "idle";
  if (localUnloadControl?.available && connected && status?.dependencies && !unloadingModel) {
    const pendingMessage = "模型已釋放或狀態尚未同步，暫時無法卸載。";
    const busyMessage = "字幕或模型正在使用、載入，或狀態尚未確認，暫時無法卸載。";
    if (unloadBusy()) localUnloadControl.message.textContent = busyMessage;
    else if (!ownedModelLoaded()) localUnloadControl.message.textContent = pendingMessage;
    else if ([pendingMessage, busyMessage].includes(localUnloadControl.message.textContent)) localUnloadControl.message.textContent = "";
  }
  if (localUnloadControl && !localUnloadControl.available && !unloadingModel) {
    const resident = deps?.qualityModelLoaded ? "Qwen 1.7B Q8" : deps?.modelLoaded ? "Qwen 0.6B" : null;
    if (resident) localUnloadControl.message.textContent = resident + " 已載入，此控制程式未取得卸載權限。";
    else if (!localUnloadControl.message.textContent.startsWith("模型已卸載"))
      localUnloadControl.message.textContent = connected ? "目前沒有可由此控制程式安全卸載的模型。" : "無法確認模型狀態。";
  }
  ui.retry.hidden = connected && !unknown;
  ui.retry.textContent = unknown ? "重新查詢模型狀態" : "重試連線";
  ui.enable.disabled = !connected || busy || running || ["starting", "stopping", "recovering"].includes(status?.state);
  ui.listen.disabled = !running || busy || settingsSaving || unknown || Boolean(loading || blocker) || captionState !== "idle";
  ui["stop-listen"].disabled = captionState === "idle" || captionState === "stopping";
  ui.shutdown.disabled = !connected || busy || status?.state === "stopped";
  const waitMessage = unknown ? "無法確認 Edison 模型狀態，請稍後重試。" :
    loading ? loading + " 正在載入，請稍候。" : blocker ? blocker + " 目前已載入，請待 Edison 釋放後再開始字幕。" : "";
  ui.activity.textContent = waitMessage && running && captionState === "idle" && !busy ? waitMessage :
    activity || (running ? "服務已啟用，可開始字幕。" : connected ? "服務已關閉，可隨時啟用。" : "請確認私人網路連線。");
  const message = errorMessage || (connected ? status?.error || status?.dependencyError : "");
  ui.error.textContent = message || "";
  ui.error.hidden = !message;
  ui.captions.textContent = transcript;
  ui.partial.textContent = partial;
  ui.empty.hidden = Boolean(transcript || partial);
  copyTranscript.disabled = downloadTranscript.disabled = completeTranscript.length === 0;
}

function forgetCaptions() {
  transcript = "";
  partial = "";
  completeTranscript.length = 0;
  transcriptMessage.textContent = transcriptHint;
}

copyTranscript.addEventListener("click", async () => {
  if (!completeTranscript.length) return;
  try {
    await navigator.clipboard.writeText(completeTranscript.join(""));
    transcriptMessage.textContent = "完整字幕已複製。";
  } catch {
    transcriptMessage.textContent = "無法複製字幕，請改用下載完整字幕。";
  }
});
downloadTranscript.addEventListener("click", () => {
  if (!completeTranscript.length) return;
  let url, link;
  try {
    const blob = new Blob(["\uFEFF", completeTranscript.join("")], { type: "text/plain;charset=utf-8" });
    url = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = url;
    link.download = "hearlens-transcript-" + new Date().toISOString().slice(0, 10) + ".txt";
    document.body.append(link);
    link.click();
    transcriptMessage.textContent = "已建立字幕下載檔。";
  } catch {
    transcriptMessage.textContent = "無法下載字幕，請改用複製完整字幕。";
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});

function discardCapture() {
  const current = provider;
  provider = null;
  captionState = "idle";
  activeMode = null;
  partial = "";
  if (current) void current.dispose().catch(() => {});
}

async function refresh() {
  if (!authenticated) return;
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      status = await request("/api/control/status");
      connected = true;
      const [session, modelState] = await Promise.all([
        request("/api/auth/session").catch(() => null),
        status.state === "running" ? request("/api/v1/asr/status", "GET", 10000).catch(() => null) : null,
      ]);
      asrStatus = typeof modelState?.status === "string" && typeof modelState?.qwen3_vllm?.state === "string"
        ? modelState : null;
      if (session?.authenticated) configureLocalUnload(session.localModelUnload, session.localModelUnloadId);
    } catch (error) {
      if (error.status === 401) {
        setAuthenticated(false);
        loginMessage.textContent = "工作階段已失效，請重新登入。";
      }
      connected = false;
      errorMessage = error.message;
      if (provider) {
        discardCapture();
        activity = "連線已中斷，字幕已停止。重新連線後可再次開始。";
      }
    } finally {
      statusRequest = null;
      render();
    }
  })();
  return statusRequest;
}

async function serviceAction(action) {
  if (busy) return;
  busy = true;
  errorMessage = "";
  activity = action === "start" ? "正在啟用 HearLens…" : "正在關閉 HearLens…";
  if (action === "stop") {
    discardCapture();
    forgetCaptions();
  }
  render();
  try {
    const result = await request("/api/control/" + action, "POST", 200000);
    if (action === "start") activity = "服務已啟用，可開始字幕。";
    else {
      const cleanup = result.modelUnload;
      activity = cleanup?.state === "unloaded" ? "HearLens 已關閉，專用模型已卸載。" :
        cleanup?.state === "not_owned" ? "HearLens 已關閉，沒有此控制程式持有的模型可卸載。" :
        cleanup?.state === "local_only" ? "HearLens 已關閉。模型卸載僅限本機私人入口。" :
        cleanup?.error ? "HearLens 已關閉，模型未卸載。" + cleanup.error :
        "HearLens 已關閉，模型卸載狀態尚未確認。";
    }
  } catch (error) {
    errorMessage = error.message;
    activity = "";
  } finally {
    busy = false;
    await refresh();
  }
}

function startCaptions() {
  if (provider || busy || settingsSaving || !connected || status?.state !== "running" || !asrStatus || loadingModel() || competingModel(captionMode)) return;
  errorMessage = "";
  partial = "";
  captionState = "starting";
  activity = "正在啟動字幕，首次載入模型可能需要數分鐘。";
  activeMode = captionMode;
  resetDiagnostics();
  record("start", { code: activeMode });
  const Provider = activeMode === "quality" ? EdisonLocalAsrProvider : EdisonQwen3StreamProvider;
  const android = isAndroidPlatform({
    userAgent: navigator.userAgent || "", platform: navigator.userAgentData?.platform || navigator.platform || "",
  });
  const current = new Provider({
    endpoint: location.origin, sameOrigin: true, model: "qwen3-asr-1.7b-q8",
    allowedOrigin: document.querySelector('meta[name="hearlens-origin"]')?.content, languageMode,
    captureMode: android ? CAPTURE_MODES.VOICE : CAPTURE_MODES.RAW,
    sentenceAware: activeMode === "quality" && android,
    onStatus: item => {
      if (provider !== current) return;
      if (item.state === "loading") activity = "正在載入 Qwen 模型，請保持頁面開啟。";
      if (item.state === "processing" && captionState === "listening") activity = "正在完成分段字幕。";
      if (item.state === "listening") {
        captionState = "listening";
        activity = "正在接收麥克風音訊。";
        void refresh();
      }
      render();
    },
    onPartial: item => {
      if (provider !== current) return;
      partial = item.text || "";
      if (partial && Number.isFinite(item.latencyMs)) record("caption", { latencyMs: item.latencyMs, partial: true });
      render();
    },
    onFinal: item => {
      if (provider !== current) return;
      if (typeof item.text !== "string" || !item.text.trim()) return;
      if (Number.isFinite(item.latencyMs)) record("caption", { latencyMs: item.latencyMs });
      const separator = !transcript ? "" : item.continuation
        ? (!item.punctuationOnly && /[A-Za-z0-9]$/.test(transcript) && /^[A-Za-z0-9]/.test(item.text) ? " " : "")
        : "\n";
      completeTranscript.push(separator, item.text);
      transcript = (transcript + separator + item.text).slice(-60000);
      render();
    },
    onError: item => {
      if (provider !== current) return;
      record("interruption", { code: item.code || "provider-error" });
      errorMessage = item.message || "字幕串流已中斷。";
      activity = "字幕已停止，可重新開始。";
      discardCapture();
      render();
    },
  });
  provider = current;
  render();
  // Call directly within the button gesture for Safari microphone and AudioContext activation.
  void current.start().catch(error => {
    if (provider !== current) return;
    if (error.status === 401) {
      setAuthenticated(false);
      loginMessage.textContent = "工作階段已失效，請重新登入。";
      return;
    }
    record("interruption", { code: error.name === "NotAllowedError" ? "microphone-denied" : "startup-failed" });
    errorMessage = error.name === "NotAllowedError" ? "請允許 Safari 使用麥克風。" : error.message;
    activity = "字幕未啟動。";
    discardCapture();
    render();
  });
}

async function stopCaptions() {
  const current = provider;
  if (!current || captionState === "stopping") return;
  captionState = "stopping";
  activity = "正在完成字幕…";
  render();
  try {
    if (current.active) await current.stop();
    else await current.dispose();
  } catch (error) {
    errorMessage = error.message;
    record("interruption", { code: "stop-failed" });
  }
  finally {
    if (provider === current) {
      provider = null;
      captionState = "idle";
      activeMode = null;
      partial = "";
      record("stop", { code: "user-stop" });
      activity = "字幕已停止。";
      await current.dispose();
      render();
    }
  }
}

loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  const password = passwordInput.value;
  passwordInput.value = "";
  loginButton.disabled = true;
  loginMessage.textContent = "正在登入。";
  try {
    await request("/api/auth/login", "POST", 15000, { password });
    await checkSession();
  } catch (error) { loginMessage.textContent = error.message; }
  finally { loginButton.disabled = false; }
});
settingsForm.addEventListener("submit", async event => {
  event.preventDefault();
  const password = settingsPassword.value, selected = languageInput.value, mode = modeInput.value;
  settingsPassword.value = "";
  const button = element("save-settings");
  button.disabled = true;
  settingsSaving = true;
  settingsMessage.textContent = "正在儲存設定。";
  render();
  try {
    const result = await request("/api/control/settings", "POST", 15000, { password, languageMode: selected, captionMode: mode });
    languageMode = result.languageMode;
    captionMode = result.captionMode;
    languageInput.value = languageMode;
    modeInput.value = captionMode;
    render();
    settingsMessage.textContent = "設定已儲存，將在下次開始字幕時套用。";
  } catch (error) { settingsMessage.textContent = error.message; }
  finally { button.disabled = false; settingsSaving = false; render(); }
});
element("logout").addEventListener("click", async () => {
  discardCapture();
  forgetCaptions();
  try {
    await request("/api/auth/logout", "POST");
    setAuthenticated(false);
    loginMessage.textContent = "已登出。";
  } catch (error) { errorMessage = error.message; render(); }
});
ui.enable.addEventListener("click", () => void serviceAction("start"));
ui.listen.addEventListener("click", startCaptions);
ui["stop-listen"].addEventListener("click", () => void stopCaptions());
ui.shutdown.addEventListener("click", () => void serviceAction("stop"));
ui.retry.addEventListener("click", () => { errorMessage = ""; void refresh(); });
window.addEventListener("online", () => { errorMessage = ""; void checkSession(); });
window.addEventListener("offline", () => {
  connected = false;
  errorMessage = "裝置已離線。";
  if (provider) { record("interruption", { code: "network-offline" }); discardCapture(); activity = "字幕已停止。"; }
  render();
});
document.addEventListener("visibilitychange", () => {
  if (provider) {
    record("visibility", { code: document.hidden ? "background" : "foreground" });
    activity = document.hidden ? "已切換分頁，持續字幕中。" : "已返回頁面，字幕維持執行。";
    render();
  }
  if (!document.hidden) void checkSession();
});
window.addEventListener("pagehide", () => {
  if (provider) {
    record("interruption", { code: "pagehide" });
    activity = "頁面已離開，字幕已停止。返回後可重新開始。";
  }
  discardCapture();
  forgetCaptions();
  render();
});
window.addEventListener("pageshow", () => { if (!document.hidden) void checkSession(); });
setInterval(() => { if (!document.hidden) { if (authenticated) void refresh(); else void checkSession(); } }, 15000);
render();
void checkSession();
