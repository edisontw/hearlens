import { EdisonQwen3StreamProvider } from "../stt/providers/edison-qwen3-stream.mjs";

const element = id => document.getElementById(id);
const ui = Object.fromEntries(["connection", "service", "model", "gpu", "retry", "enable",
  "listen", "stop-listen", "shutdown", "activity", "error", "captions", "partial", "empty"]
  .map(id => [id, element(id)]));
const stateNames = { stopped: "已關閉", starting: "啟用中", running: "已啟用",
  stopping: "關閉中", recovering: "復原中", error: "異常" };
let status = null, connected = false, busy = false, provider = null;
let captionState = "idle", activity = "", errorMessage = "", partial = "", transcript = "";
let statusRequest = null;

async function request(path, method = "GET", timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { method, credentials: "omit", cache: "no-store",
      signal: controller.signal, ...(method === "POST" ? {
        headers: { "Content-Type": "application/json" }, body: "{}",
      } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "服務回應失敗。");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("服務回應逾時。");
    if (error instanceof TypeError) throw new Error("私人服務連線失敗，請確認 Tailscale 連線。");
    throw error;
  } finally { clearTimeout(timer); }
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
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      status = await request("/api/control/status");
      connected = true;
    } catch (error) {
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
    endpoint: location.origin, sameOrigin: true, languageMode: "zh", captureMode: "raw",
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

ui.enable.addEventListener("click", () => void serviceAction("start"));
ui.listen.addEventListener("click", startCaptions);
ui["stop-listen"].addEventListener("click", () => void stopCaptions());
ui.shutdown.addEventListener("click", () => void serviceAction("stop"));
ui.retry.addEventListener("click", () => { errorMessage = ""; void refresh(); });
window.addEventListener("online", () => { errorMessage = ""; void refresh(); });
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
  } else { void refresh(); }
});
window.addEventListener("pagehide", () => { discardCapture(); forgetCaptions(); render(); });
window.addEventListener("pageshow", () => { if (!document.hidden) void refresh(); });
setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
render();
void refresh();
