import { isProtectedRemoteAsset } from "./static-assets.mjs";
import { request as httpRequest } from "node:http";
import { remoteSettings } from "./access-origin.mjs";
import { createPasswordSessions } from "./password-sessions.mjs";
import { validLanguage, validCaptionMode } from "./settings.mjs";
import { qualityModel, qualityLoadPath, batchPath, prepareBatchRequest, readBatchResult } from "./batch-gateway.mjs";
export { remoteSettings } from "./access-origin.mjs";

const model = "qwen3-asr-0.6b-vllm";
const loadPath = "/api/v1/asr/models/" + model + "/load";
const streamPath = "/api/v1/asr/stream/" + model;
const statusPath = "/api/v1/asr/status";
const upstream = "http://127.0.0.1:8765";

function refererOrigin(value) {
  try { return new URL(value).origin; } catch { return null; }
}
function isLoopback(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
export function authorizeBrowser(request, { mode, remote, localPort, controlPort, navigation = false, upgrade = false }) {
  const headers = request.headers;
  if (!isLoopback(request.socket.remoteAddress)) return false;
  let expected;
  if (mode === "remote") {
    if (!remote || headers.host !== remote.host) return false;
    expected = remote.origin;
  } else if (mode === "local") {
    if (headers.host !== "127.0.0.1:" + localPort ||
        Object.keys(headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-"))) return false;
    expected = "http://127.0.0.1:" + localPort;
  } else return false;
  const origin = headers.origin;
  const site = headers["sec-fetch-site"];
  if (origin && origin !== expected) return false;
  if (upgrade || request.method !== "GET" && request.method !== "HEAD") {
    return origin === expected && (!site || site === "same-origin");
  }
  if (site && site !== "same-origin" && !(navigation && site === "none")) return false;
  if (navigation && (!site || site === "none" || site === "same-origin")) return true;
  return origin === expected || site === "same-origin" || refererOrigin(headers.referer) === expected;
}

function json(response, status, data) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(data));
}
async function smallJson(request) {
  if (Number(request.headers["content-length"] || 0) > 2048) throw new Error("body");
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2048) throw new Error("body");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
async function emptyObject(request) {
  if (Number(request.headers["content-length"] || 0) > 1024) throw new Error("body");
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024) throw new Error("body");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return;
  const value = JSON.parse(text);
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length) throw new Error("body");
}
function safeResult(path, data) {
  if (path === "/health") {
    const transient = data.capabilities?.transient_transcription;
    return { status: data.status, ...(transient ? { capabilities: { transient_transcription: {
      available: transient.available === true, purged_before_response: transient.purged_before_response === true } } } : {}) };
  }
  if (path === statusPath) {
    const q = data.qwen3_vllm || {};
    const models = (Array.isArray(data.models) ? data.models : [])
      .filter(entry => [model, qualityModel].includes(entry.id))
      .map(entry => ({ id: entry.id, available: entry.available === true, status: entry.status }));
    const crispActive = data.active_model_id === qualityModel;
    const crispLoading = data.loading_model_id === qualityModel;
    return { qwen3_vllm: { loaded: q.loaded === true, model_id: q.model_id, state: q.state },
      status: crispActive || crispLoading || data.status === "error" ? data.status : "not_started",
      active_model_id: crispActive ? qualityModel : null,
      loading_model_id: data.loading_model_id ? (crispLoading ? qualityModel : "other") : null,
      ...(data.status === "error" ? { last_error: "Edison 分段模型載入失敗，請檢查 GPU 狀態。" } : {}),
      models };
  }
  return { state: data.state || "accepted" };
}
function upstreamFailure(path, status, detail) {
  if (status === 401 || status === 403) return { status: 502, error: "Edison 拒絕閘道來源，請檢查本機服務設定。" };
  if (path !== loadPath && path !== qualityLoadPath) return { status, error: "Edison ASR 連線失敗（HTTP " + status + "）。" };
  if (status === 409) {
    const reason = typeof detail === "string" ? detail : "";
    if (/RAM|commit|記憶體/i.test(reason)) return { status, error: "Edison 的 Windows RAM 或 Commit 資源未達載入門檻，請釋放記憶體後重試。" };
    if (/其他.*GPU|GPU.*佇列|GPU lease|等待.*GPU/i.test(reason)) return { status, error: "Edison GPU 正由其他工作使用，請稍後重試。" };
    if (/GPU|VRAM|顯存/i.test(reason)) return { status, error: "Edison 的 GPU 資源未達載入門檻，請確認 GPU 狀態後重試。" };
    return { status, error: "Edison 資源保護暫時拒絕載入 Qwen（HTTP 409），請稍後重試。" };
  }
  return { status, error: "Edison 無法載入 Qwen（HTTP " + status + "），請檢查 Edison 模型狀態後重試。" };
}
function rejectUpgrade(socket, status = 403) {
  if (!socket.destroyed) socket.end("HTTP/1.1 " + status + " Rejected\r\nConnection: close\r\n\r\n");
}

export function createGateway({ config, getAuthConfig = async () => config, isEnabled, getStatus, start, stop, servePage,
  getSettings = async () => ({ languageMode: "zh" }), saveSettings = async () => { throw new Error("Unavailable"); },
  onActivity = () => {}, upstreamUrl = upstream }) {
  const target = new URL(upstreamUrl);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.pathname !== "/" || target.search || target.hash || target.username || target.password) throw new Error("Invalid loopback upstream");
  let remote = null;
  const sessions = createPasswordSessions();
  const localPort = config.controlPort + 2;
  const remotePort = config.controlPort + 3;
  const streams = new Set();
  const pending = new Set();
  let ownedModel = null, unloadingModel = false, closingService = false;
  async function refreshAccess() {
    const current = await getAuthConfig();
    const next = remoteSettings(current);
    const originChanged = (remote?.origin || "") !== (next?.origin || "");
    const passwordChanged = sessions.update(current.password);
    remote = next;
    if (originChanged || passwordChanged) {
      sessions.reset();
      closeConnections();
    }
    for (const stream of streams) if (!sessions.active(stream.session)) {
      stream.request?.destroy(); stream.upstream?.destroy(); stream.client.destroy();
    }
  }
  function expectedOrigin(mode) {
    return mode === "local" ? "http://127.0.0.1:" + localPort : remote?.origin;
  }
  function authorize(request, mode, extra = {}) {
    return authorizeBrowser(request, { mode, remote, localPort, controlPort: config.controlPort, ...extra });
  }
  function closeConnections({ preserveOwnedModel = false } = {}) {
    if (!preserveOwnedModel) ownedModel = null;
    for (const controller of pending) controller.abort();
    for (const entry of streams) {
      entry.request?.destroy();
      entry.upstream?.destroy();
      entry.client.destroy();
    }
  }
  async function releaseOwnedModel(modelId) {
    if (unloadingModel || streams.size || pending.size)
      return { status: 409, body: { error: "HearLens 或模型工作仍在執行，未卸載。" } };
    if (!ownedModel || ownedModel.modelId !== modelId)
      return { status: 409, body: { error: "目前模型無本機 HearLens 所有權，未卸載。" } };
    const owner = ownedModel;
    unloadingModel = true;
    const controller = new AbortController();
    pending.add(controller);
    try {
      const result = await fetch(upstreamUrl + "/api/v1/hearlens/asr/models/" + owner.modelId + "/unload", {
        method: "POST", body: "{}", redirect: "error",
        headers: { origin: target.origin, "content-type": "application/json", "x-hearlens-asr-owner": owner.token },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]) });
      if (!result.ok) {
        if (result.status === 409) return { status: 409, body: { error: "模型忙碌、型號不符或所有權無法確認，未卸載。" } };
        ownedModel = null;
        return { status: 503, body: { error: "Edison 無法確認安全卸載。" } };
      }
      const data = await result.json();
      if (data.state !== "unloaded" || data.model_id !== owner.modelId) {
        ownedModel = null;
        return { status: 503, body: { error: "Edison 無法確認安全卸載。" } };
      }
      if (ownedModel === owner) ownedModel = null;
      return { status: 200, body: { state: "unloaded", modelId: owner.modelId } };
    } catch {
      ownedModel = null;
      return { status: 503, body: { error: "Edison 無法確認安全卸載。" } };
    } finally { pending.delete(controller); unloadingModel = false; onActivity(); }
  }
  async function handleHttp(request, response, mode) {
    const path = request.url || "";
    const navigation = path === "/" && (request.method === "GET" || request.method === "HEAD");
    try { await refreshAccess(); } catch { return json(response, 503, { error: "控制設定無法讀取。" }); }
    if (!authorize(request, mode, { navigation })) return json(response, 403, { error: "Forbidden" });
    const assetPath = path.split("?")[0];
    if (isProtectedRemoteAsset(assetPath) && !sessions.lookup(request, mode, expectedOrigin(mode))) {
      return json(response, 401, { error: "請先輸入密碼登入。" });
    }
    if (navigation || (["GET", "HEAD"].includes(request.method) &&
        (assetPath.startsWith("/remote/") || assetPath.startsWith("/stt/providers/")))) {
      const served = await servePage(request, response, mode, assetPath, expectedOrigin(mode));
      if (served !== false) return;
    }
    const origin = expectedOrigin(mode);
    const session = sessions.lookup(request, mode, origin);
    if (path === "/api/auth/session" && request.method === "GET")
      return json(response, 200, { configured: sessions.configured, authenticated: Boolean(session),
        ...(mode === "local" && session ? {
          localModelUnload: ownedModel ? "available" : "unavailable",
          ...(ownedModel ? { localModelUnloadId: ownedModel.modelId } : {}),
        } : {}) });
    if (path === "/api/auth/login" && request.method === "POST") {
      let body;
      try {
        if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] || "")) throw new Error("body");
        body = await smallJson(request);
        if (!body || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.password !== "string") throw new Error("body");
      } catch { return json(response, 400, { error: "登入資料格式錯誤。" }); }
      let result;
      try { result = await sessions.login(body.password, mode, origin); }
      catch { return json(response, 503, { error: "無法驗證密碼。" }); }
      if (result.status !== 200) {
        const error = result.status === 429 ? "嘗試次數過多，請稍後再試。" :
          result.status === 503 ? "尚未設定 HearLens 密碼，請先在 Windows 設定。" : "密碼錯誤。";
        return json(response, result.status, { error });
      }
      response.setHeader("set-cookie", result.cookie);
      onActivity();
      return json(response, 200, { authenticated: true });
    }
    if (!session) return json(response, 401, { error: "請先輸入密碼登入。" });
    if (path === "/api/auth/logout" && request.method === "POST") {
      try { await emptyObject(request); } catch { return json(response, 400, { error: "Invalid request" }); }
      const result = sessions.logout(request, mode);
      for (const stream of streams) if (stream.session === result.token) {
        stream.request?.destroy(); stream.upstream?.destroy(); stream.client.destroy();
      }
      response.setHeader("set-cookie", result.cookie);
      return json(response, 200, { authenticated: false });
    }
    onActivity();
    if (closingService && request.method === "POST")
      return json(response, 409, { error: "HearLens 正在關閉，請稍後重試。" });
    if (path === "/api/control/unload-model" && request.method === "POST") {
      if (mode !== "local") return json(response, 404, { error: "Not found" });
      let body;
      try {
        if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] || "")) throw new Error("body");
        body = await smallJson(request);
        if (!body || Array.isArray(body) || Object.keys(body).length !== 1 ||
            ![model, qualityModel].includes(body.modelId)) throw new Error("body");
      } catch { return json(response, 400, { error: "模型識別碼無效。" }); }
      if (closingService) return json(response, 409, { error: "HearLens 正在關閉。" });
      const result = await releaseOwnedModel(body.modelId);
      return json(response, result.status, result.body);
    }
    if (unloadingModel && [batchPath, loadPath, qualityLoadPath].includes(path))
      return json(response, 409, { error: "模型正在卸載，請稍後重試。" });
    if (path === "/api/control/settings" && request.method === "GET") {
      try { return json(response, 200, await getSettings()); }
      catch { return json(response, 503, { error: "無法讀取字幕設定。" }); }
    }
    if (path === "/api/control/settings" && request.method === "POST") {
      let body;
      try {
        if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] || "")) throw new Error("body");
        body = await smallJson(request);
        if (!body || Array.isArray(body) || ![2, 3].includes(Object.keys(body).length) ||
            !validLanguage(body.languageMode) || typeof body.password !== "string" ||
            Object.keys(body).some(key => !["password", "languageMode", "captionMode"].includes(key)) ||
            (body.captionMode !== undefined && !validCaptionMode(body.captionMode))) throw new Error("body");
      } catch { return json(response, 400, { error: "字幕設定格式錯誤。" }); }
      let confirmation;
      try { confirmation = await sessions.confirm(body.password); }
      catch { return json(response, 503, { error: "無法驗證密碼。" }); }
      if (confirmation.status !== 200) return json(response, confirmation.status, { error: confirmation.status === 429 ? "嘗試次數過多，請稍後再試。" : "密碼錯誤，設定未變更。" });
      try {
        await refreshAccess();
        if (!sessions.lookup(request, mode, origin)) return json(response, 401, { error: "工作階段已失效。" });
        const captionMode = body.captionMode ?? (await getSettings()).captionMode ?? "live";
        return json(response, 200, await saveSettings(body.languageMode, captionMode));
      } catch { return json(response, 503, { error: "無法儲存字幕設定。" }); }
    }
    if (path === "/api/control/status" && request.method === "GET") {
      try { return json(response, 200, { ...await getStatus(), activeStreams: streams.size }); }
      catch { return json(response, 503, { error: "無法取得服務狀態。" }); }
    }
    if ((path === "/api/control/start" || path === "/api/control/stop") && request.method === "POST") {
      try {
        try { await emptyObject(request); } catch { return json(response, 400, { error: "Invalid request" }); }
        if (closingService || unloadingModel) return json(response, 409, { error: "HearLens 正在關閉或卸載模型。" });
        if (path.endsWith("/start")) return json(response, 200, await start());
        closingService = true;
        try {
          const result = await stop();
          let modelUnload = { state: mode === "local" ? "not_owned" : "local_only" };
          if (mode === "local" && ownedModel) {
            // Closing aborts this gateway's streams and pending requests.
            for (let i = 0; i < 40 && (streams.size || pending.size); i++)
              await new Promise(resolve => setTimeout(resolve, 50));
            if (ownedModel) {
              const release = await releaseOwnedModel(ownedModel.modelId);
              modelUnload = release.status === 200 ? { state: "unloaded" } :
                { state: release.status === 409 ? "busy_or_unverified" : "failed", error: release.body.error };
            }
          }
          return json(response, 200, { ...result, modelUnload });
        } finally { closingService = false; }
      } catch (error) { return json(response, 503, { error: error.message || "服務操作失敗。" }); }
    }
    if (path === batchPath && request.method === "POST") {
      if (!isEnabled()) return json(response, 409, { error: "HearLens 服務尚未啟用。" });
      let form;
      try { form = await prepareBatchRequest(request); }
      catch (error) { return json(response, error.status || 400, { error: "分段音訊格式或大小無效。" }); }
      if (!isEnabled() || unloadingModel || closingService) return json(response, 409, { error: "HearLens 已關閉或模型正在卸載。" });
      const controller = new AbortController();
      pending.add(controller);
      const cancel = () => { if (!response.writableEnded) controller.abort(); };
      response.once("close", cancel);
      try {
        const healthResponse = await fetch(upstreamUrl + "/api/v1/health", {
          headers: { origin: target.origin }, redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
        const health = healthResponse.ok ? await healthResponse.json() : null;
        if (health?.capabilities?.transient_transcription?.available !== true ||
            health?.capabilities?.transient_transcription?.purged_before_response !== true) {
          return json(response, 503, { error: "Edison 未提供暫存清理保證，分段字幕未傳送。" });
        }
        if (!isEnabled() || closingService || controller.signal.aborted) return json(response, 409, { error: "HearLens 服務已關閉。" });
        const result = await fetch(upstreamUrl + batchPath, { method: "POST", body: form,
          headers: { origin: target.origin, accept: "application/json",
            ...(mode === "local" && ownedModel?.modelId === qualityModel ? { "x-hearlens-asr-owner": ownedModel.token } : {}) }, redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]) });
        if (!result.ok) return json(response, result.status === 401 || result.status === 403 ? 502 : result.status,
          { error: "Edison 分段辨識失敗（HTTP " + result.status + "），請確認 GPU 狀態。" });
        if (result.headers.get("x-edison-transient") !== "true") {
          const id = result.headers.get("x-edison-task-id") || "";
          let cleaned = false;
          if (/^[0-9a-f]{32}$/.test(id)) {
            const taskUrl = upstreamUrl + "/api/v1/tasks/" + id;
            const options = { headers: { origin: target.origin }, redirect: "error", signal: AbortSignal.timeout(15000) };
            try {
              await fetch(taskUrl, { ...options, method: "DELETE" });
              cleaned = (await fetch(taskUrl, { ...options, method: "GET" })).status === 404;
            } catch {}
          }
          return json(response, 503, { error: cleaned
            ? "Edison 未確認暫存契約，任務已清理，字幕已停止。"
            : "Edison 未確認暫存清理，字幕已停止。請檢查 Edison 任務狀態。" });
        }
        const data = await readBatchResult(result);
        response.setHeader("x-edison-transient", "true");
        return json(response, 200, data);
      } catch {
        return json(response, 503, { error: "Edison 分段辨識或暫存清理未確認，字幕已停止。" });
      } finally {
        pending.delete(controller);
        response.off("close", cancel);
        onActivity();
      }
    }
    const allowed = (request.method === "GET" && ["/health", statusPath].includes(path)) ||
      (request.method === "POST" && [loadPath, qualityLoadPath].includes(path));
    if (!allowed) return json(response, 404, { error: "Not found" });
    if (!isEnabled()) return json(response, 409, { error: "HearLens 服務尚未啟用。" });
    if (request.method === "POST") {
      try { await emptyObject(request); } catch { return json(response, 400, { error: "Invalid request" }); }
    }
    if (request.method === "POST" && (unloadingModel || closingService))
      return json(response, 409, { error: "模型正在卸載，請稍後重試。" });
    const controller = new AbortController();
    pending.add(controller);
    const cancel = () => { if (!response.writableEnded) controller.abort(); };
    response.once("close", cancel);
    try {
      const scopedModel = mode === "local" && request.method === "POST" ?
        (path === loadPath ? model : path === qualityLoadPath ? qualityModel : null) : null;
      const targetPath = scopedModel ? "/api/v1/hearlens/asr/models/" + scopedModel + "/load" :
        path === "/health" ? "/api/v1/health" : path;
      const headers = { origin: target.origin, accept: "application/json",
        ...(scopedModel && ownedModel?.modelId === scopedModel ? { "x-hearlens-asr-owner": ownedModel.token } : {}) };
      if (request.method === "POST") headers["content-type"] = "application/json";
      const result = await fetch(upstreamUrl + targetPath, { method: request.method, headers,
        ...(request.method === "POST" ? { body: "{}" } : {}),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]), redirect: "error" });
      if (!result.ok) {
        const data = await result.json().catch(() => ({}));
        const failure = upstreamFailure(path, result.status, data?.detail);
        return json(response, failure.status, { error: failure.error });
      }
      const length = Number(result.headers.get("content-length") || 0);
      if (length > 2 * 1024 * 1024) throw new Error("response");
      const data = await result.json();
      if (scopedModel) {
        if (controller.signal.aborted || data.model_id !== scopedModel ||
            !["owned", "shared"].includes(data.state)) throw new Error("ownership");
        if (data.state === "owned") {
          if (typeof data.owner_token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.owner_token)) throw new Error("ownership");
          ownedModel = { modelId: scopedModel, token: data.owner_token };
        } else ownedModel = null;
        return json(response, 200, { state: "available" });
      }
      return json(response, 200, safeResult(path, data));
    } catch { return json(response, 503, { error: "Edison ASR 連線失敗。" }); }
    finally { pending.delete(controller); response.off("close", cancel); }
  }
  async function handleUpgrade(request, client, head, mode) {
    try { await refreshAccess(); } catch { return rejectUpgrade(client, 503); }
    if (!authorize(request, mode, { upgrade: true })) return rejectUpgrade(client);
    const session = sessions.lookup(request, mode, expectedOrigin(mode));
    if (!session) return rejectUpgrade(client, 401);
    const key = request.headers["sec-websocket-key"];
    if (request.url !== streamPath || request.method !== "GET" ||
        String(request.headers.upgrade).toLowerCase() !== "websocket" ||
        request.headers["sec-websocket-version"] !== "13" ||
        typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return rejectUpgrade(client, 400);
    if (!isEnabled() || unloadingModel || closingService) return rejectUpgrade(client, 409);
    if (streams.size >= 2) return rejectUpgrade(client, 429);
    onActivity();
    const entry = { client, request: null, upstream: null, session: session.token };
    const expiryTimer = setTimeout(() => client.destroy(), Math.max(1, session.expires - Date.now()));
    expiryTimer.unref();
    streams.add(entry);
    const cleanup = () => {
      clearTimeout(expiryTimer);
      streams.delete(entry);
      entry.request?.destroy();
      entry.upstream?.destroy();
      onActivity();
    };
    client.once("close", cleanup);
    client.on("error", () => client.destroy());
    const proxy = httpRequest({ hostname: target.hostname, port: Number(target.port || 80), path: streamPath, method: "GET",
      headers: { host: target.host, origin: target.origin, connection: "Upgrade",
        ...(mode === "local" && ownedModel?.modelId === model ? { "x-hearlens-asr-owner": ownedModel.token } : {}),
        upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key } });
    entry.request = proxy;
    proxy.setTimeout(180000, () => proxy.destroy(new Error("timeout")));
    proxy.on("upgrade", (response, socket, upstreamHead) => {
      entry.upstream = socket;
      proxy.setTimeout(0);
      socket.on("error", () => client.destroy());
      socket.once("close", () => client.destroy());
      const accept = response.headers["sec-websocket-accept"];
      if (response.statusCode !== 101 || typeof accept !== "string") {
        socket.destroy(); return rejectUpgrade(client, 502);
      }
      client.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
      if (upstreamHead.length) client.write(upstreamHead);
      if (head.length) socket.write(head);
      client.pipe(socket).pipe(client);
    });
    proxy.on("response", response => { response.resume(); rejectUpgrade(client, response.statusCode || 502); });
    proxy.on("error", () => { if (!entry.upstream) rejectUpgrade(client, 502); else client.destroy(); });
    proxy.end();
  }
  return { handleHttp, handleUpgrade, closeConnections, refreshAccess, get activeStreams() { return streams.size; },
    localPort, remotePort, get remoteEnabled() { return Boolean(remote); } };
}
