import { request as httpRequest } from "node:http";

const model = "qwen3-asr-0.6b-vllm";
const loadPath = "/api/v1/asr/models/" + model + "/load";
const streamPath = "/api/v1/asr/stream/" + model;
const statusPath = "/api/v1/asr/status";
const upstream = "http://127.0.0.1:8765";

export function remoteSettings(config) {
  try {
    const value = config.remote;
    if (!value || typeof value.origin !== "string" || typeof value.login !== "string") return null;
    const url = new URL(value.origin);
    if (url.protocol !== "https:" || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/.test(url.hostname) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        (url.port && url.port !== "8443") || value.origin.replace(/\/$/, "") !== url.origin ||
        !/^[^\s,@]+@[^\s,@]+$/.test(value.login) || value.login.length > 254) return null;
    return { origin: url.origin, host: url.host, login: value.login.toLowerCase() };
  } catch { return null; }
}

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
    if (!remote || typeof headers["tailscale-user-login"] !== "string" ||
        headers["tailscale-user-login"].toLowerCase() !== remote.login) return false;
    if (![remote.host, "127.0.0.1:" + controlPort].includes(headers.host)) return false;
    expected = remote.origin;
  } else if (mode === "local") {
    if (headers.host !== "127.0.0.1:" + localPort ||
        Object.keys(headers).some(key => key.startsWith("tailscale-") || key.startsWith("x-forwarded-"))) return false;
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
  if (path === "/health") return { status: data.status };
  if (path === statusPath) {
    const q = data.qwen3_vllm || {};
    const item = data.models?.find(entry => entry.id === model);
    return { qwen3_vllm: { loaded: q.loaded === true, model_id: q.model_id, state: q.state },
      models: item ? [{ id: model, available: item.available === true, status: item.status }] : [] };
  }
  return { state: data.state || "accepted" };
}
function rejectUpgrade(socket, status = 403) {
  if (!socket.destroyed) socket.end("HTTP/1.1 " + status + " Rejected\r\nConnection: close\r\n\r\n");
}

export function createGateway({ config, isEnabled, getStatus, start, stop, servePage, onActivity = () => {}, upstreamUrl = upstream }) {
  const target = new URL(upstreamUrl);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.pathname !== "/" || target.search || target.hash || target.username || target.password) throw new Error("Invalid loopback upstream");
  const remote = remoteSettings(config);
  const localPort = config.controlPort + 2;
  const streams = new Set();
  const pending = new Set();
  function authorize(request, mode, extra = {}) {
    return authorizeBrowser(request, { mode, remote, localPort, controlPort: config.controlPort, ...extra });
  }
  function closeConnections() {
    for (const controller of pending) controller.abort();
    for (const entry of streams) {
      entry.request?.destroy();
      entry.upstream?.destroy();
      entry.client.destroy();
    }
  }
  async function handleHttp(request, response, mode) {
    const path = request.url || "";
    const navigation = path === "/" && (request.method === "GET" || request.method === "HEAD");
    if (!authorize(request, mode, { navigation })) return json(response, 403, { error: "Forbidden" });
    onActivity();
    const assetPath = path.split("?")[0];
    if (navigation || (["GET", "HEAD"].includes(request.method) &&
        (assetPath.startsWith("/remote/") || assetPath.startsWith("/stt/providers/")))) {
      const served = await servePage(request, response, mode, assetPath);
      if (served !== false) return;
    }
    if (path === "/api/control/status" && request.method === "GET") {
      try { return json(response, 200, { ...await getStatus(), activeStreams: streams.size }); }
      catch { return json(response, 503, { error: "無法取得服務狀態。" }); }
    }
    if ((path === "/api/control/start" || path === "/api/control/stop") && request.method === "POST") {
      try {
        try { await emptyObject(request); } catch { return json(response, 400, { error: "Invalid request" }); }
        const result = path.endsWith("/start") ? await start() : await stop();
        return json(response, 200, result);
      } catch (error) { return json(response, 503, { error: error.message || "服務操作失敗。" }); }
    }
    const allowed = (request.method === "GET" && ["/health", statusPath].includes(path)) ||
      (request.method === "POST" && path === loadPath);
    if (!allowed) return json(response, 404, { error: "Not found" });
    if (!isEnabled()) return json(response, 409, { error: "HearLens 服務尚未啟用。" });
    if (request.method === "POST") {
      try { await emptyObject(request); } catch { return json(response, 400, { error: "Invalid request" }); }
    }
    const controller = new AbortController();
    pending.add(controller);
    const cancel = () => { if (!response.writableEnded) controller.abort(); };
    response.once("close", cancel);
    try {
      const targetPath = path === "/health" ? "/api/v1/health" : path;
      const headers = { origin: target.origin, accept: "application/json" };
      if (request.method === "POST") headers["content-type"] = "application/json";
      const result = await fetch(upstreamUrl + targetPath, { method: request.method, headers,
        ...(request.method === "POST" ? { body: "{}" } : {}),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]), redirect: "error" });
      if (!result.ok) return json(response, result.status, { error: "Edison ASR 操作未完成。" });
      const length = Number(result.headers.get("content-length") || 0);
      if (length > 2 * 1024 * 1024) throw new Error("response");
      const data = await result.json();
      return json(response, 200, safeResult(path, data));
    } catch { return json(response, 503, { error: "Edison ASR 連線失敗。" }); }
    finally { pending.delete(controller); response.off("close", cancel); }
  }
  function handleUpgrade(request, client, head, mode) {
    if (!authorize(request, mode, { upgrade: true })) return rejectUpgrade(client);
    const key = request.headers["sec-websocket-key"];
    if (request.url !== streamPath || request.method !== "GET" ||
        String(request.headers.upgrade).toLowerCase() !== "websocket" ||
        request.headers["sec-websocket-version"] !== "13" ||
        typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return rejectUpgrade(client, 400);
    if (!isEnabled()) return rejectUpgrade(client, 409);
    if (streams.size >= 2) return rejectUpgrade(client, 429);
    onActivity();
    const entry = { client, request: null, upstream: null };
    streams.add(entry);
    const cleanup = () => {
      streams.delete(entry);
      entry.request?.destroy();
      entry.upstream?.destroy();
      onActivity();
    };
    client.once("close", cleanup);
    client.on("error", () => client.destroy());
    const proxy = httpRequest({ hostname: target.hostname, port: Number(target.port || 80), path: streamPath, method: "GET",
      headers: { host: target.host, origin: target.origin, connection: "Upgrade",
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
  return { handleHttp, handleUpgrade, closeConnections, get activeStreams() { return streams.size; },
    localPort, remoteEnabled: Boolean(remote) };
}
