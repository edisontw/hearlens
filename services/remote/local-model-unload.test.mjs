import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { CaptionDiagnostics } from "../../apps/web/remote/diagnostics.mjs";

const Q8 = "qwen3-asr-1.7b-q8";
const LIVE = "qwen3-asr-0.6b-vllm";
const token = "A".repeat(43);
const password = "synthetic-scoped-asr-fixture";
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.close(resolve); server.closeIdleConnections?.(); });

test("local control page unloads through the scoped interface and rejects unsafe callers", async () => {
  const calls = [];
  let resident = null, busy = false, enabled = true, statusReads = 0;
  const upstream = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/api/v1/asr/status") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ status: busy ? "busy" : "available", active_model_id: resident,
        loading_model_id: null, qwen3_vllm: { state: "model_not_loaded" }, models: [] }));
    }
    calls.push({ path: req.url, owner: req.headers["x-hearlens-asr-owner"], origin: req.headers.origin,
      cookie: req.headers.cookie, authorization: req.headers.authorization });
    req.resume();
    res.setHeader("content-type", "application/json");
    const match = /^\/api\/v1\/hearlens\/asr\/models\/(qwen3-asr-1\.7b-q8|qwen3-asr-0\.6b-vllm)\/(load|unload)$/.exec(req.url);
    if (!match || req.method !== "POST") { res.writeHead(404); return res.end("{}"); }
    const [, model, action] = match;
    if (action === "load") {
      resident = model;
      return res.end(JSON.stringify({ state: "owned", model_id: model, owner_token: token }));
    }
    if (busy || resident !== model || req.headers["x-hearlens-asr-owner"] !== token) {
      res.writeHead(409); return res.end(JSON.stringify({ detail: "busy" }));
    }
    resident = null;
    return res.end(JSON.stringify({ state: "unloaded", model_id: model }));
  });
  const upstreamPort = await listen(upstream);
  let gateway;
  const local = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
  const remote = createServer((req, res) => void gateway.handleHttp(req, res, "remote"));
  const localPort = await listen(local), remotePort = await listen(remote);
  const origin = "http://127.0.0.1:" + localPort;
  const remoteOrigin = "https://hearlens.example.test";
  const config = { controlPort: localPort - 2, accessOrigin: remoteOrigin, password: await createPasswordRecord(password) };
  gateway = createGateway({ config, upstreamUrl: "http://127.0.0.1:" + upstreamPort,
    isEnabled: () => enabled, getStatus: async () => { statusReads++; return { state: enabled ? "running" : "stopped", dependencies: { qualityModelLoaded: resident === Q8 } }; },
    getSettings: async () => ({ languageMode: "zh", captionMode: "live" }),
    start: async () => { enabled = true; return { state: "running" }; },
    stop: async () => { enabled = false; gateway.closeConnections({ preserveOwnedModel: true }); return { state: "stopped", enabled }; }, servePage: () => false });
  const localHeaders = { origin, "content-type": "application/json" };
  const remoteHeaders = { host: "hearlens.example.test", origin: remoteOrigin, "content-type": "application/json" };
  const call = (path, headers, body = "{}", method = "POST", port = localPort) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
    });
    req.on("error", reject);
    req.end(method === "POST" ? body : undefined);
  });
  async function login(headers, port = localPort) {
    const response = await call("/api/auth/login", headers, JSON.stringify({ password }), "POST", port);
    assert.equal(response.status, 200);
    return { ...headers, cookie: response.headers.get("set-cookie").split(";")[0] };
  }
  try {
    assert.equal((await call("/api/control/unload-model", localHeaders, JSON.stringify({ modelId: Q8 }))).status, 401);
    const authenticated = await login(localHeaders);
    const session = async headers => (await call("/api/auth/session", headers, undefined, "GET")).json();
    assert.equal((await session(authenticated)).localModelUnload, "unavailable");
    const remoteAuth = await login(remoteHeaders, remotePort);
    assert.equal((await call("/api/control/unload-model", remoteAuth, JSON.stringify({ modelId: Q8 }), "POST", remotePort)).status, 404);
    assert.equal((await call("/api/control/unload-model", { ...authenticated, origin: remoteOrigin }, JSON.stringify({ modelId: Q8 }))).status, 403);
    assert.equal((await call("/api/control/unload-model", authenticated, JSON.stringify({ modelId: Q8 }))).status, 409);
    assert.equal(calls.length, 0);
    const loaded = await call("/api/v1/asr/models/" + Q8 + "/load", authenticated);
    assert.equal(loaded.status, 200);
    assert.deepEqual(await loaded.json(), { state: "available" });
    assert.equal(calls[0].path, "/api/v1/hearlens/asr/models/" + Q8 + "/load");
    assert.equal((await session(authenticated)).localModelUnloadId, Q8);
    assert.equal((await session(remoteAuth)).localModelUnload, undefined);
    enabled = false;
    gateway.closeConnections({ preserveOwnedModel: true });

    // Run the actual private page module with a DOM fixture and the real gateway.
    const source = (await readFile(new URL("./private-ui/legacy-app.mjs", import.meta.url), "utf8"))
      .replace(/^import .+;\r?$/gm, "");
    const nodes = new Map(), inserted = [];
    function element(id) {
      const listeners = new Map();
      return { id, hidden: false, disabled: true, checked: false, value: "", textContent: "", children: [], listeners,
        parentElement: { append: item => inserted.push(item) }, append(...items) { this.children.push(...items); },
        remove() { this.removed = true; }, setAttribute() {}, addEventListener(type, fn) { listeners.set(type, fn); } };
    }
    const node = id => { if (!nodes.has(id)) nodes.set(id, element(id)); return nodes.get(id); };
    const browserFetch = (path, options = {}) => fetch(origin + path, { ...options,
      headers: { ...options.headers, origin, cookie: authenticated.cookie } });
    const noCapture = class { constructor() { throw Error("Capture must not start"); } };
    runInNewContext(source, { document: { getElementById: node, createElement: element, querySelector: () => ({ content: origin }),
      hidden: false, addEventListener() {} }, window: { addEventListener() {} }, navigator: {},
      location: { origin }, fetch: browserFetch, AbortController, setTimeout, clearTimeout, setInterval() {},
      CaptionDiagnostics, EdisonLocalAsrProvider: noCapture, EdisonQwen3StreamProvider: noCapture });
    for (let i = 0; i < 200 && !inserted.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(inserted.length, 1);
    const [button, message] = inserted[0].children;
    for (let i = 0; i < 200 && button.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button.disabled, false);
    resident = null;
    node("retry").listeners.get("click")();
    for (let i = 0; i < 200 && !button.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button.disabled, true);
    assert.match(message.textContent, /已釋放|尚未同步/);
    resident = Q8;
    node("retry").listeners.get("click")();
    for (let i = 0; i < 200 && button.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button.disabled, false);
    enabled = true;
    busy = true;
    node("retry").listeners.get("click")();
    for (let i = 0; i < 200 && !button.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button.disabled, true);
    assert.match(message.textContent, /使用|載入/);
    enabled = false;
    node("retry").listeners.get("click")();
    for (let i = 0; i < 200 && button.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(button.disabled, false);
    await button.listeners.get("click")();
    assert.match(message.textContent, /忙碌|無法|未卸載/);
    assert.equal(resident, Q8);
    busy = false;
    const previousStatusReads = statusReads;
    await button.listeners.get("click")();
    assert.ok(statusReads > previousStatusReads, "unload refreshes model status");
    assert.match(message.textContent, /已卸載/);
    assert.equal(resident, null);
    assert.equal((await session(authenticated)).localModelUnload, "unavailable");
    assert.equal(calls.at(-1).path, "/api/v1/hearlens/asr/models/" + Q8 + "/unload");
    assert.equal(calls.at(-1).owner, token);
    assert.ok(calls.every(call => call.origin === "http://127.0.0.1:" + upstreamPort &&
      !call.cookie && !call.authorization));
    assert.ok(calls.every(call => !call.path.endsWith("/asr/models/unload")));

    enabled = true;
    assert.equal((await call("/api/v1/asr/models/" + Q8 + "/load", authenticated)).status, 200);
    const remoteClose = await call("/api/control/stop", remoteAuth, "{}", "POST", remotePort);
    assert.equal(remoteClose.status, 200);
    assert.equal((await remoteClose.json()).modelUnload.state, "local_only");
    assert.equal(resident, Q8);
    enabled = true;
    busy = true;
    const busyClose = await call("/api/control/stop", authenticated);
    assert.equal(busyClose.status, 200);
    assert.equal((await busyClose.json()).modelUnload.state, "busy_or_unverified");
    assert.equal(resident, Q8);
    busy = false;
    const close = await call("/api/control/stop", authenticated);
    assert.equal(close.status, 200);
    assert.equal((await close.json()).modelUnload.state, "unloaded");
    assert.equal(resident, null);
  } finally {
    gateway.closeConnections();
    await Promise.all([close(local), close(remote), close(upstream)]);
  }
});
