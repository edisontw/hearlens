import { EdisonQwen3StreamProvider } from "../stt/providers/edison-qwen3-stream.mjs";
import { EdisonLocalAsrProvider } from "../stt/providers/edison-local-asr.mjs";
import { CaptionDiagnostics } from "./diagnostics.mjs";

const element = id => document.getElementById(id);
const ui = Object.fromEntries(["connection", "service", "model", "gpu", "retry", "enable",
  "listen", "stop-listen", "shutdown", "activity", "error", "captions", "partial", "empty"]
  .map(id => [id, element(id)]));
const stateNames = { stopped: "已關閉", starting: "啟用中", running: "已啟用",
  stopping: "關閉中", recovering: "復原中", error: "異常" };
let status = null, connected = false, busy = false, provider = null, authenticated = false, settingsSaving = false;
const loginPanel = element("login-panel"), loginForm = element("login-form"), passwordInput = element("password");
const loginButton = element("login"), loginMessage = element("login-message"), protectedPanel = element("protected");
const settingsForm = element("settings-form"), languageInput = element("language");
const settingsPassword = element("settings-password"), settingsMessage = element("settings-message");
let languageMode = "zh", captionMode = "live", activeMode = null;
let activeBackground = false;
const backgroundInput = element("background-listening");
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
  if (authenticated && !value) {
    discardCapture();
    forgetCaptions();
    status = null;
    connected = false;
    settingsPassword.value = "";
    backgroundInput.checked = false;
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

async function checkSession() {
  try {
    const session = await request("/api/auth/session");
    loginButton.disabled = !session.configured;
    if (!session.configured) loginMessage.textContent = "請先在 Windows 執行 Set-HearLensPassword.ps1 設定密碼。";
    else if (!session.authenticated) loginMessage.textContent = "輸入密碼後即可操作服務。";
    const wasAuthenticated = authenticated;
    setAuthenticated(session.authenticated);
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

function render() {
  const running = connected && status?.state === "running";
  const deps = status?.dependencies;
  ui.connection.textContent = connected ? "已連線" : "未連線";
  ui.service.textContent = connected ? (stateNames[status?.state] || "未知") : "無法查詢";
  const quality = (activeMode || captionMode) === "quality";
  const loaded = quality ? deps?.qualityModelLoaded : deps?.modelLoaded;
  const available = quality ? deps?.qualityModelAvailable : deps?.modelAvailable;
  const modelName = quality ? "Qwen 1.7B Q8" : "Qwen 0.6B";
  ui.model.textContent = !connected ? "無法查詢" : loaded ? modelName + " 已載入" :
    available ? modelName + " 可載入" : "尚未就緒";
  element("mode-description").textContent = quality
    ? "使用 Edison Qwen3-ASR 1.7B Q8 分段辨識" : "使用 Edison Qwen3-ASR 0.6B 即時串流";
  const gpu = deps?.gpu;
  ui.gpu.textContent = !connected ? "無法查詢" : gpu?.available ?
    gpu.name + (gpu.freeMiB != null ? " · 可用 " + Math.round(gpu.freeMiB) + " MiB" : "") : "尚未就緒";
  ui.retry.hidden = connected;
  ui.enable.disabled = !connected || busy || running || ["starting", "stopping", "recovering"].includes(status?.state);
  ui.listen.disabled = !running || busy || settingsSaving || captionState !== "idle";
  backgroundInput.disabled = captionState !== "idle";
  ui["stop-listen"].disabled = captionState === "idle" || captionState === "stopping";
  ui.shutdown.disabled = !connected || busy || status?.state === "stopped";
  ui.activity.textContent = activity || (running ? "服務已啟用，可開始字幕。" :
    connected ? "服務已關閉，可隨時啟用。" : "請確認私人網路連線。");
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
  activeBackground = false;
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
    await request("/api/control/" + action, "POST", 200000);
    activity = action === "start" ? "服務已啟用，可開始字幕。" : "服務已關閉，可重新啟用。";
  } catch (error) {
    errorMessage = error.message;
    activity = "";
  } finally {
    busy = false;
    await refresh();
  }
}

function startCaptions() {
  if (provider || busy || settingsSaving || !connected || status?.state !== "running") return;
  errorMessage = "";
  partial = "";
  captionState = "starting";
  activity = "正在啟動字幕，首次載入模型可能需要數分鐘。";
  activeMode = captionMode;
  activeBackground = backgroundInput.checked === true;
  resetDiagnostics();
  record("start", { code: activeMode });
  const Provider = activeMode === "quality" ? EdisonLocalAsrProvider : EdisonQwen3StreamProvider;
  const current = new Provider({
    endpoint: location.origin, sameOrigin: true, model: "qwen3-asr-1.7b-q8",
    allowedOrigin: document.querySelector('meta[name="hearlens-origin"]')?.content, languageMode, captureMode: "raw",
    onStatus: item => {
      if (provider !== current) return;
      if (item.state === "loading") activity = "正在載入 Qwen 模型，請保持頁面開啟。";
      if (item.state === "processing" && captionState === "listening") activity = "正在完成分段字幕。";
      if (item.state === "listening") {
        captionState = "listening";
        activity = "正在接收麥克風音訊。";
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
      activeBackground = false;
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
    setAuthenticated(true);
    await loadSettings();
    await refresh();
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
  if (document.hidden) {
    // Match the main page's opt-in background policy. Page navigation still stops capture.
    if (provider && !activeBackground) {
      record("interruption", { code: "page-hidden" });
      discardCapture();
      activity = "頁面已離開，字幕已停止。返回後可重新開始。";
      render();
    } else if (provider) {
      record("visibility", { code: "background" });
      activity = "已切換分頁，嘗試繼續字幕。";
      render();
    }
  } else {
    if (provider && activeBackground) {
      record("visibility", { code: "foreground" });
      activity = "已返回頁面，字幕維持執行。";
      render();
    }
    void checkSession();
  }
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
