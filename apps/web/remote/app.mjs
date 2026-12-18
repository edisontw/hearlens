import { EdisonQwen3StreamProvider } from "../stt/providers/edison-qwen3-stream.mjs";

const element = id => document.getElementById(id);
const ui = Object.fromEntries(["connection", "service", "model", "gpu", "retry", "enable",
  "listen", "stop-listen", "shutdown", "activity", "error", "captions", "partial", "empty"]
  .map(id => [id, element(id)]));
const stateNames = { stopped: "已關閉", starting: "啟用中", running: "已啟用",
  stopping: "關閉中", recovering: "復原中", error: "異常" };
let status = null, connected = false, busy = false, provider = null, authenticated = false;
const loginPanel = element("login-panel"), loginForm = element("login-form"), passwordInput = element("password");
const loginButton = element("login"), loginMessage = element("login-message"), protectedPanel = element("protected");
const settingsForm = element("settings-form"), languageInput = element("language");
const settingsPassword = element("settings-password"), settingsMessage = element("settings-message");
let languageMode = "zh";
let captionState = "idle", activity = "", errorMessage = "", partial = "", transcript = "";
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
    languageMode = "zh";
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
  ui.model.textContent = !connected ? "無法查詢" : deps?.modelLoaded ? "Qwen 已載入" :
    deps?.modelAvailable ? "Qwen 可載入" : "尚未就緒";
  const gpu = deps?.gpu;
  ui.gpu.textContent = !connected ? "無法查詢" : gpu?.available ?
    gpu.name + (gpu.freeMiB != null ? " · 可用 " + Math.round(gpu.freeMiB) + " MiB" : "") : "尚未就緒";
  ui.retry.hidden = connected;
  ui.enable.disabled = !connected || busy || running || ["starting", "stopping", "recovering"].includes(status?.state);
  ui.listen.disabled = !running || busy || captionState !== "idle";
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
}

function forgetCaptions() {
  transcript = "";
  partial = "";
}

function discardCapture() {
  const current = provider;
  provider = null;
  captionState = "idle";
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
  if (provider || busy || !connected || status?.state !== "running") return;
  errorMessage = "";
  partial = "";
  captionState = "starting";
  activity = "正在啟動字幕，首次載入模型可能需要數分鐘。";
  const current = new EdisonQwen3StreamProvider({
    endpoint: location.origin, sameOrigin: true,
    allowedOrigin: document.querySelector('meta[name="hearlens-origin"]')?.content, languageMode, captureMode: "raw",
    onStatus: item => {
      if (provider !== current) return;
      if (item.state === "loading") activity = "正在載入 Qwen 模型，請保持頁面開啟。";
      if (item.state === "listening") {
        captionState = "listening";
        activity = "正在接收麥克風音訊。";
      }
      render();
    },
    onPartial: item => {
      if (provider !== current) return;
      partial = item.text || "";
      render();
    },
    onFinal: item => {
      if (provider !== current) return;
      transcript = (transcript + (transcript ? "\n" : "") + item.text).slice(-60000);
      render();
    },
    onError: item => {
      if (provider !== current) return;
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
  } catch (error) { errorMessage = error.message; }
  finally {
    if (provider === current) {
      provider = null;
      captionState = "idle";
      partial = "";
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
  const password = settingsPassword.value, selected = languageInput.value;
  settingsPassword.value = "";
  const button = element("save-settings");
  button.disabled = true;
  try {
    const result = await request("/api/control/settings", "POST", 15000, { password, languageMode: selected });
    languageMode = result.languageMode;
    languageInput.value = languageMode;
    settingsMessage.textContent = "設定已儲存，將在下次開始字幕時套用。";
  } catch (error) { settingsMessage.textContent = error.message; }
  finally { button.disabled = false; }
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
  if (provider) { discardCapture(); activity = "字幕已停止。"; }
  render();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (provider) {
      discardCapture();
      activity = "頁面已離開，字幕已停止。返回後可重新開始。";
      render();
    }
  } else { void checkSession(); }
});
window.addEventListener("pagehide", () => { discardCapture(); forgetCaptions(); render(); });
window.addEventListener("pageshow", () => { if (!document.hidden) void checkSession(); });
setInterval(() => { if (!document.hidden) { if (authenticated) void refresh(); else void checkSession(); } }, 15000);
render();
void checkSession();
