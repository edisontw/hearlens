import { EdisonQwen3StreamProvider } from "../stt/providers/edison-qwen3-stream.mjs";
import { EdisonLocalAsrProvider } from "../stt/providers/edison-local-asr.mjs";
import { createCaptionView } from "./caption-view.mjs";
import { retainedCaptionText, recentTranscriptItems, currentCaptionText } from "./transcript-window.mjs";
import { renderCaptionRecall } from "./caption-recall-view.mjs";
import { SESSION_REVIEW_PAGE_SIZE } from "./transcript-review.mjs";
import { createCaptionFocusMode } from "./caption-focus.mjs";
import { preserveCaptionScrollOnLayoutChange } from "./caption-scroll.mjs";
import { captionSizePixels, normalizeCaptionSizeLevel } from "./caption-size.mjs";
import { createCaptionScreenWakeLock } from "./caption-screen-wake-lock.mjs";
import { assertCaptionSessionCurrent, shouldInterruptForPageEvent } from "./caption-lifecycle.mjs";
import { stopCaptionProviderSafely, disposeCaptionResourcesSafely } from "./caption-stop.mjs";
import { CaptionDiagnostics } from "./diagnostics.mjs";

const el = id => document.getElementById(id);
const view = createCaptionView({ caption: el("caption"), status: el("status"), jump: el("caption-jump-latest") });
const diagnostics = new CaptionDiagnostics();
const names = { stopped: "已關閉", starting: "啟用中", running: "已啟用",
  stopping: "關閉中", recovering: "復原中", error: "異常" };
const eventNames = { start: "開始", caption: "字幕延遲", interruption: "中斷", stop: "停止", visibility: "頁面狀態" };
let authenticated = false, connected = false, busy = false, saving = false, status = null;
let language = "zh", mode = "live", session = null, phase = "idle", cleanupFailed = false, sessionCounter = 0;
let activity = "", errorMessage = "", statusRequest = null;
let finals = [], displayFinals = [], lastFinal = null, interim = "", interimAt = null, cleared = false;
let recallMode = "recent", reviewCount = SESSION_REVIEW_PAGE_SIZE, reviewSignature = "";
let recognized = "", recognizedAt = 0;
const recallEls = Object.fromEntries([
  ["recallList", "recall-list"], ["recallMeta", "recall-meta"], ["recallRecent", "recall-recent"],
  ["recallComplete", "recall-complete"], ["recallLoadEarlier", "recall-load-earlier"],
].map(([key, id]) => [key, el(id)]));

function record(type, details = {}) {
  diagnostics.record(type, details);
  const summary = diagnostics.summary();
  el("latency-summary").textContent = summary.count
    ? "延遲樣本 " + summary.count + " 筆，P95 " + summary.p95 + " ms。" : "尚無延遲資料。";
  el("diagnostics").textContent = diagnostics.events.slice(-12).map(event =>
    (event.elapsedMs / 1000).toFixed(1) + "s · " + (eventNames[event.type] || event.type) +
    (event.code ? " · " + event.code : "") + (event.latencyMs !== null ? " · " + event.latencyMs + " ms" : "")
  ).join("\n");
}
function resetDiagnostics() {
  diagnostics.reset();
  el("latency-summary").textContent = "尚無延遲資料。";
  el("diagnostics").textContent = "";
}
async function request(path, method = "GET", timeout = 15000, body = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { method, credentials: "same-origin", cache: "no-store",
      signal: controller.signal, ...(method === "POST" ? {
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "服務回應失敗。");
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("服務回應逾時。");
    if (error instanceof TypeError) throw new Error("私人服務連線失敗，請確認 HTTPS 連線。");
    throw error;
  } finally { clearTimeout(timer); }
}
function resetCaptions() {
  finals = []; displayFinals = []; lastFinal = null; interim = ""; interimAt = null; cleared = false;
  recognized = ""; recognizedAt = 0;
  recallMode = "recent"; reviewCount = SESSION_REVIEW_PAGE_SIZE; reviewSignature = "";
  el("recall-panel").hidden = true;
  el("recall").setAttribute("aria-expanded", "false");
  el("recall-list").replaceChildren();
}
function renderCaption() {
  const now = Date.now();
  displayFinals = recentTranscriptItems(displayFinals, now);
  const text = retainedCaptionText(displayFinals, lastFinal, interim, interimAt, now);
  view.update(text || (cleared ? "" : phase === "listening" ? "正在聆聽…" :
    phase === "starting" ? "正在啟動…" : "字幕會顯示在這裡。"));
  if (!el("recall-panel").hidden) renderRecall();
}
function renderRecall() {
  reviewSignature = renderCaptionRecall({
    els: recallEls, recallView: recallMode, sessionFinals: finals, reviewVisibleCount: reviewCount,
    sessionCounter, lastFullReviewSignature: reviewSignature, transcript: finals, ROLLING_WINDOW_MS: 30000,
    liveInterim: now => currentCaptionText([], interim, interimAt, now),
    recentRecognizedText: now => now - recognizedAt <= 30000 ? recognized : "",
  });
}
function applyEvent(kind, item) {
  const text = String(item.text || "").trim();
  if (text) { recognized = text; recognizedAt = Date.now(); }
  if (kind === "partial") {
    interim = text; interimAt = text ? Date.now() : null;
    if (text) cleared = false;
  } else {
    interim = ""; interimAt = null;
    if (text) {
      const final = { text, time: Date.now() };
      finals.push(final); displayFinals.push(final); lastFinal = final; cleared = false;
    }
  }
  if (text && Number.isFinite(item.latencyMs)) record("caption", { latencyMs: item.latencyMs, partial: kind === "partial" });
  renderCaption();
}
const wake = createCaptionScreenWakeLock({
  requestWakeLock: navigator.wakeLock?.request ? type => navigator.wakeLock.request(type) : null,
  onState: state => {
    const labels = { idle: "開始聆聽時會嘗試保持螢幕開啟（可能增加耗電）。", held: "螢幕保持開啟。",
      unsupported: "此瀏覽器不支援保持螢幕開啟。", unavailable: "無法保持螢幕開啟。",
      requesting: "正在要求保持螢幕開啟。", released: "系統已釋放螢幕保持功能。" };
    el("screen-awake-status").textContent = labels[state] || "";
  },
});
function render() {
  const running = connected && status?.state === "running", deps = status?.dependencies;
  el("connection").textContent = connected ? "已連線" : "未連線";
  el("service").textContent = connected ? names[status?.state] || "未知" : "無法查詢";
  const quality = (session?.mode || mode) === "quality";
  const loaded = quality ? deps?.qualityModelLoaded : deps?.modelLoaded;
  const available = quality ? deps?.qualityModelAvailable : deps?.modelAvailable;
  const modelName = quality ? "Qwen 1.7B Q8" : "Qwen 0.6B";
  el("model").textContent = !connected ? "無法查詢" : loaded ? modelName + " 已載入" : available ? modelName + " 可載入" : "尚未就緒";
  el("mode-description").textContent = quality ? "使用 Edison Qwen3-ASR 1.7B Q8 分段辨識" : "使用 Edison Qwen3-ASR 0.6B 即時串流";
  const gpu = deps?.gpu;
  el("gpu").textContent = !connected ? "無法查詢" : gpu?.available
    ? gpu.name + (gpu.freeMiB != null ? " · 可用 " + Math.round(gpu.freeMiB) + " MiB" : "") : "尚未就緒";
  el("retry").hidden = connected;
  el("enable").disabled = !connected || busy || running || ["starting", "stopping", "recovering"].includes(status?.state);
  el("shutdown").disabled = !connected || busy || status?.state === "stopped";
  el("start").disabled = !running || busy || saving || phase !== "idle" || cleanupFailed;
  el("stop").disabled = phase === "idle" || phase === "stopping";
  el("background-listening").disabled = phase !== "idle";
  el("activity").textContent = activity || (running ? "服務已啟用，可開始字幕。" :
    connected ? "服務已關閉，可隨時啟用。" : "請確認私人網路連線。");
  const error = errorMessage || (connected ? status?.error || status?.dependencyError : "");
  el("error").textContent = error || ""; el("error").hidden = !error;
  renderCaption();
}
function setAuthenticated(value) {
  if (authenticated && !value) {
    if (session) void finish(session, false);
    resetCaptions(); status = null; connected = false;
    el("settings-password").value = ""; el("background-listening").checked = false;
    language = "zh"; mode = "live"; resetDiagnostics();
  }
  authenticated = value;
  el("login-panel").hidden = value; el("protected").hidden = !value;
  render();
}
async function loadSettings() {
  try {
    const settings = await request("/api/control/settings");
    language = ["zh", "auto", "en"].includes(settings.languageMode) ? settings.languageMode : "zh";
    mode = ["live", "quality"].includes(settings.captionMode) ? settings.captionMode : "live";
    el("language").value = language; el("caption-mode").value = mode;
    el("settings-message").textContent = "設定會在下次開始字幕時套用。";
  } catch (error) { el("settings-message").textContent = error.message; }
}
async function checkSession() {
  try {
    const result = await request("/api/auth/session");
    el("login").disabled = !result.configured;
    el("login-message").textContent = result.configured ? "輸入密碼後即可操作服務。" : "請先在 Windows 設定 HearLens 密碼。";
    const wasAuthenticated = authenticated;
    setAuthenticated(result.authenticated);
    if (result.authenticated) {
      if (!wasAuthenticated) await loadSettings();
      await refresh();
    }
  } catch (error) {
    setAuthenticated(false); el("login").disabled = true; el("login-message").textContent = error.message;
  }
}
async function refresh() {
  if (!authenticated) return;
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      status = await request("/api/control/status"); connected = true;
      if (session && status.state !== "running" && phase !== "stopping") {
        record("interruption", { code: "service-stopped" });
        void finish(session, false, "HearLens 已關閉，字幕已停止。");
      }
    }
    catch (error) {
      if (error.status === 401) {
        setAuthenticated(false); el("login-message").textContent = "工作階段已失效，請重新登入。";
      }
      connected = false; errorMessage = error.message;
      if (session) {
        record("interruption", { code: "connection-lost" });
        void finish(session, false, "連線已中斷，字幕已停止。");
      }
    } finally { statusRequest = null; render(); }
  })();
  return statusRequest;
}
async function serviceAction(action) {
  if (busy) return;
  busy = true; errorMessage = "";
  activity = action === "start" ? "正在啟用 HearLens…" : "正在關閉 HearLens…";
  if (action === "stop") {
    if (session) await finish(session, false);
    resetCaptions();
  }
  render();
  try {
    await request("/api/control/" + action, "POST", 200000);
    activity = action === "start" ? "服務已啟用，可開始字幕。" : "服務已關閉，可重新啟用。";
  } catch (error) { errorMessage = error.message; activity = ""; }
  finally { busy = false; await refresh(); }
}
async function finish(current, graceful, message = "字幕已停止。") {
  if (current.finishing) {
    if (!graceful) {
      current.acceptEvents = false;
      void current.provider.dispose().catch(() => {});
    }
    return current.finishing;
  }
  phase = "stopping"; wake.stop();
  if (!graceful) current.acceptEvents = false;
  view.setStatus("停止中…", "processing"); render();
  current.finishing = (async () => {
    let clean = true;
    if (graceful) {
      clean = await stopCaptionProviderSafely(current.provider, code => record("interruption", { code: "stop-" + code }));
      if (clean) clean = await disposeCaptionResourcesSafely(current.provider, async () => {}, code =>
        record("interruption", { code: "dispose-" + code }));
    } else {
      clean = await disposeCaptionResourcesSafely(current.provider, async () => {}, code =>
        record("interruption", { code: "dispose-" + code }));
    }
    if (session === current) {
      session = null; phase = "idle"; interim = ""; interimAt = null;
      cleanupFailed ||= !clean;
      activity = !authenticated ? "" : clean ? message : "字幕清理未完成，請重新載入頁面。";
      view.setStatus(clean ? "已停止" : "停止異常，請重新載入頁面", clean ? "idle" : "error");
      if (authenticated) record("stop", { code: graceful ? "user-stop" : "interrupted" });
      render();
    }
  })();
  return current.finishing;
}
function startCaptions() {
  if (session || phase !== "idle" || cleanupFailed || busy || saving || !connected || status?.state !== "running") return;
  errorMessage = ""; phase = "starting"; activity = "正在啟動字幕，首次載入模型可能需要數分鐘。";
  resetDiagnostics(); record("start", { code: mode });
  const current = { id: ++sessionCounter, mode, background: el("background-listening").checked, ready: false, acceptEvents: true,
    pending: [], provider: null, finishing: null };
  const Provider = mode === "quality" ? EdisonLocalAsrProvider : EdisonQwen3StreamProvider;
  const event = (kind, item) => {
    if (session !== current || !current.acceptEvents) return;
    if (!current.ready) current.pending.push([kind, item]); else applyEvent(kind, item);
  };
  current.provider = new Provider({
    endpoint: location.origin, sameOrigin: true, model: "qwen3-asr-1.7b-q8", languageMode: language,
    allowedOrigin: document.querySelector('meta[name="hearlens-origin"]')?.content, captureMode: "raw",
    onStatus: item => {
      if (session !== current || !current.acceptEvents || phase === "stopping") return;
      if (item.state === "loading") { view.setStatus("載入模型…", "loading"); activity = item.label || "正在載入模型。"; }
      else if (item.state === "processing" && phase === "listening") view.setStatus("辨識中", "processing");
      else if (item.state === "listening") { view.setStatus("正在聆聽", "listening"); activity = "正在接收麥克風音訊。"; }
      render();
    },
    onPartial: item => event("partial", item),
    onFinal: item => event("final", item),
    onError: item => {
      if (session !== current || !current.acceptEvents) return;
      record("interruption", { code: item.code || "provider-error" });
      if (phase === "stopping") return;
      errorMessage = item.message || "字幕串流已中斷。";
      void finish(current, false, "字幕已停止，可重新開始。");
    },
  });
  session = current; view.setStatus("啟動中…", "loading"); render();
  void wake.start();
  // Invoke in the click gesture so Safari can request microphone and AudioContext access.
  void current.provider.start().then(() => {
    if (session !== current || phase === "stopping") return;
    assertCaptionSessionCurrent(current.id, session?.id ?? 0, document.hidden, current.background);
    resetCaptions(); current.ready = true; phase = "listening";
    view.setStatus("正在聆聽", "listening"); activity = "正在接收麥克風音訊。";
    for (const [kind, item] of current.pending) applyEvent(kind, item);
    current.pending = []; render();
  }).catch(error => {
    if (session !== current || phase === "stopping") return;
    const interrupted = error.name === "CaptionSessionInterrupted";
    record("interruption", { code: interrupted ? "page-hidden" :
      error.name === "NotAllowedError" ? "microphone-denied" : "startup-failed" });
    errorMessage = interrupted ? "" : error.name === "NotAllowedError" ? "請允許瀏覽器使用麥克風。" : error.message;
    if (error.status === 401) {
      setAuthenticated(false); el("login-message").textContent = "工作階段已失效，請重新登入。";
    } else void finish(current, false, "字幕未啟動。");
  });
}
el("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  const password = el("password").value; el("password").value = ""; el("login").disabled = true;
  el("login-message").textContent = "正在登入。";
  try { await request("/api/auth/login", "POST", 15000, { password }); setAuthenticated(true); await loadSettings(); await refresh(); }
  catch (error) { el("login-message").textContent = error.message; }
  finally { el("login").disabled = false; }
});
el("settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  const password = el("settings-password").value, selected = el("language").value, selectedMode = el("caption-mode").value;
  el("settings-password").value = ""; el("save-settings").disabled = true; saving = true;
  el("settings-message").textContent = "正在儲存設定。"; render();
  try {
    const result = await request("/api/control/settings", "POST", 15000, { password, languageMode: selected, captionMode: selectedMode });
    language = result.languageMode; mode = result.captionMode;
    el("language").value = language; el("caption-mode").value = mode;
    el("settings-message").textContent = "設定已儲存，將在下次開始字幕時套用。";
  } catch (error) { el("settings-message").textContent = error.message; }
  finally { el("save-settings").disabled = false; saving = false; render(); }
});
el("logout").addEventListener("click", async () => {
  if (session) await finish(session, false);
  resetCaptions();
  try { await request("/api/auth/logout", "POST"); setAuthenticated(false); el("login-message").textContent = "已登出。"; }
  catch (error) { errorMessage = error.message; render(); }
});
el("enable").addEventListener("click", () => void serviceAction("start"));
el("shutdown").addEventListener("click", () => void serviceAction("stop"));
el("start").addEventListener("click", startCaptions);
el("stop").addEventListener("click", () => { if (session) void finish(session, true); });
el("retry").addEventListener("click", () => { errorMessage = ""; void checkSession(); });
el("caption").addEventListener("scroll", view.syncJump, { passive: true });
el("caption-jump-latest").addEventListener("click", view.jumpLatest);
window.addEventListener("resize", view.syncJump);
el("clear-caption").addEventListener("click", () => {
  displayFinals = []; lastFinal = null; interim = ""; interimAt = null; cleared = true; renderCaption();
});
createCaptionFocusMode({ body: document.body, button: el("caption-focus-toggle"),
  onLayoutChange: apply => { preserveCaptionScrollOnLayoutChange(el("caption"), apply); view.syncJump(); } });
function size(level) {
  const selected = normalizeCaptionSizeLevel(level);
  preserveCaptionScrollOnLayoutChange(el("caption"), () => {
    document.documentElement.style.setProperty("--caption-size", captionSizePixels(selected) + "px");
  });
  for (const button of document.querySelectorAll("[data-caption-size]")) {
    const active = button.dataset.captionSize === selected;
    button.classList.toggle("selected", active); button.setAttribute("aria-pressed", String(active));
  }
  view.syncJump();
}
for (const button of document.querySelectorAll("[data-caption-size]")) {
  button.addEventListener("click", () => size(button.dataset.captionSize));
}
size("normal");
el("recall").addEventListener("click", () => {
  el("recall-panel").hidden = false; el("recall").setAttribute("aria-expanded", "true");
  recallMode = "recent"; reviewSignature = ""; renderRecall(); el("close-recall").focus({ preventScroll: true });
});
el("close-recall").addEventListener("click", () => {
  el("recall-panel").hidden = true; el("recall").setAttribute("aria-expanded", "false"); el("recall").focus();
});
for (const [id, choice] of [["recall-recent", "recent"], ["recall-complete", "session"]]) {
  el(id).addEventListener("click", () => { recallMode = choice; reviewCount = SESSION_REVIEW_PAGE_SIZE; reviewSignature = ""; renderRecall(); });
}
el("recall-load-earlier").addEventListener("click", () => {
  const list = el("recall-list"), top = list.scrollTop, height = list.scrollHeight;
  reviewCount += SESSION_REVIEW_PAGE_SIZE; renderRecall(); list.scrollTop = top + Math.max(0, list.scrollHeight - height);
});
function pageEvent(type) {
  if (session && shouldInterruptForPageEvent(type, document.visibilityState, session.background)) {
    record("interruption", { code: type === "pagehide" ? "pagehide" : "page-hidden" });
    void finish(session, false, "字幕已暫停；返回頁面後請手動重新開始。");
  } else if (session && type === "visibilitychange") {
    record("visibility", { code: document.hidden ? "background" : "foreground" });
  }
}
document.addEventListener("visibilitychange", () => {
  pageEvent("visibilitychange");
  if (!document.hidden) void checkSession();
});
window.addEventListener("pagehide", () => { pageEvent("pagehide"); resetCaptions(); render(); });
window.addEventListener("pageshow", () => { if (!document.hidden) void checkSession(); });
window.addEventListener("offline", () => {
  connected = false; errorMessage = "裝置已離線。";
  if (session) { record("interruption", { code: "network-offline" }); void finish(session, false); }
  render();
});
window.addEventListener("online", () => { errorMessage = ""; void checkSession(); });
setInterval(() => { if (!document.hidden) { if (authenticated) void refresh(); else void checkSession(); } }, 15000);
setInterval(() => { if (authenticated && !document.hidden) renderCaption(); }, 1000);
render(); void checkSession();
