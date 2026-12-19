import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { CaptionDiagnostics } from "../../apps/web/remote/diagnostics.mjs";

const read = name => readFile(new URL("./private-ui/" + (name === "app.mjs" ? "legacy-app.mjs" : "legacy.html"), import.meta.url), "utf8");
let source = await read("app.mjs"), html = await read("index.html");
if (process.env.HEARLENS_BACKGROUND_ENTRY) {
  const origin = process.env.HEARLENS_BACKGROUND_ENTRY;
  assert.equal(origin, "http://127.0.0.1:18445");
  async function asset(path) {
    const response = await fetch(origin + path, { headers: { referer: origin + "/", "sec-fetch-site": "same-origin" },
      signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    return response.text();
  }
  const served = await asset("/remote/app.mjs");
  assert.equal(served, source, "served script must match the checkout");
  source = served;
  html = await asset("/");
}
const app = source.replace(/^import .+;\r?$/gm, "");
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

for (const mode of ["live", "quality"]) {
  test("private " + mode + " captions continue across tab changes", async () => {
    const nodes = new Map(), documentEvents = new Map(), windowEvents = new Map(), providers = [];
    let competing = true, serviceState = "running", modelState = "idle";
    function node(id) {
      assert.notEqual(id, "background-listening");
      if (!nodes.has(id)) {
        const listeners = new Map();
        nodes.set(id, { id, listeners, value: "", textContent: "", hidden: false, disabled: false,
          parentElement: { append() {} }, append() {}, remove() {}, setAttribute() {},
          addEventListener(type, callback) { listeners.set(type, callback); } });
      }
      return nodes.get(id);
    }
    const document = { hidden: false, getElementById: node, querySelector: () => ({ content: "http://127.0.0.1:18445" }),
      addEventListener(type, callback) { documentEvents.set(type, callback); } };
    const window = { addEventListener(type, callback) { windowEvents.set(type, callback); } };
    class FakeProvider {
      constructor(options) { this.options = options; this.active = false; this.stops = 0; this.disposals = 0; providers.push(this); }
      async start() { this.active = true; this.options.onStatus({ state: "listening" }); }
      async stop() { this.stops++; this.active = false; }
      async dispose() { this.disposals++; this.active = false; }
    }
    const fetch = async (path, options) => {
      if (path === "/api/v1/asr/status") {
        if (modelState === "unavailable") throw Error("unavailable");
        return { ok: true, json: async () => ({ status: "not_started", qwen3_vllm: { model_id: "qwen3-asr-0.6b-vllm",
          state: modelState === "loading" ? "model_loading" : "model_not_loaded" } }) };
      }
      if (path === "/api/control/start" || path === "/api/control/stop") {
        assert.equal(options.method, "POST");
        serviceState = path.endsWith("/start") ? "running" : "stopped";
        return { ok: true, json: async () => ({ state: serviceState, modelUnload: { state: "unloaded" } }) };
      }
      const data = path === "/api/auth/session" ? { configured: true, authenticated: true } :
        path === "/api/control/settings" ? { languageMode: "zh", captionMode: mode } :
        path === "/api/control/status" ? { state: serviceState, dependencies: { modelAvailable: true, qualityModelAvailable: true,
          ...(competing ? mode === "quality" ? { modelLoaded: true } : { qualityModelLoaded: true } : {}) } } : null;
      assert.ok(data, "unexpected request " + path);
      return { ok: true, json: async () => data };
    };
    runInNewContext(app, { document, window, navigator: { userAgent: "Android", platform: "Android" },
      location: { origin: "http://127.0.0.1:18445" }, fetch, AbortController, setTimeout, clearTimeout, setInterval() {},
      CaptionDiagnostics, CAPTURE_MODES: { VOICE: "voice", RAW: "raw" }, isAndroidPlatform: () => true,
      EdisonLocalAsrProvider: FakeProvider, EdisonQwen3StreamProvider: FakeProvider });
    await settle();
    assert.doesNotMatch(html, /background-listening|切換分頁時繼續字幕/);
    assert.equal(node("listen").disabled, true);
    assert.match(node("model").textContent, /等待.*釋放/);
    node("listen").listeners.get("click")();
    assert.equal(providers.length, 0);
    competing = false;
    modelState = "unavailable";
    node("retry").listeners.get("click")();
    await settle();
    assert.equal(node("listen").disabled, true);
    assert.match(node("model").textContent, /無法確認/);
    assert.equal(node("retry").hidden, false);
    modelState = "loading";
    node("retry").listeners.get("click")();
    await settle();
    assert.equal(node("listen").disabled, true);
    assert.match(node("model").textContent, /載入/);
    modelState = "idle";
    node("retry").listeners.get("click")();
    await settle();
    assert.equal(node("listen").disabled, false);
    node("listen").listeners.get("click")();
    await settle();
    const provider = providers[0];
    assert.ok(provider?.active);
    provider.options.onFinal({ text: "合成字幕。" });
    document.hidden = true;
    documentEvents.get("visibilitychange")();
    assert.equal(provider.active, true);
    assert.equal(provider.stops + provider.disposals, 0);
    provider.options.onFinal({ text: "續句。" });
    document.hidden = false;
    documentEvents.get("visibilitychange")();
    await settle();
    assert.equal(provider.active, true);
    assert.match(node("captions").textContent, /合成字幕。[\s\S]*續句。/);
    node("stop-listen").listeners.get("click")();
    await settle();
    assert.equal(provider.stops, 1);
    assert.equal(provider.disposals, 1);
    node("shutdown").listeners.get("click")();
    await settle();
    assert.equal(node("service").textContent, "已關閉");
    assert.match(node("activity").textContent, /專用模型已卸載/);
    assert.equal(node("listen").disabled, true);
    assert.equal(node("enable").disabled, false);
    node("enable").listeners.get("click")();
    await settle();
    assert.equal(node("service").textContent, "已啟用");
    assert.equal(node("listen").disabled, false);
    node("listen").listeners.get("click")();
    await settle();
    assert.equal(providers.length, 2);
    windowEvents.get("pagehide")();
    await settle();
    assert.equal(providers[1].disposals, 1);
  });
}
