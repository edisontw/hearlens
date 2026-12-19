import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const origin = "http://127.0.0.1:18445";
const read = name => readFile(new URL("./private-ui/" + (name === "index.html" ? "legacy.html" : "legacy-app.mjs"), import.meta.url), "utf8");
const html = await read("index.html");
let source = await read("app.mjs");
const sourceWithImports = source;
if (process.env.HEARLENS_CAPTION_EXPORT_ENTRY) {
  assert.equal(process.env.HEARLENS_CAPTION_EXPORT_ENTRY, origin);
  async function asset(path) {
    const response = await fetch(origin + path, { headers: { referer: origin + "/", "sec-fetch-site": "same-origin" },
      signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    return response.text();
  }
  const servedHtml = await asset("/");
  for (const id of ["copy-transcript", "download-transcript", "transcript-message"])
    assert.ok(servedHtml.includes('id="' + id + '"'), "missing served control " + id);
  const servedSource = await asset("/remote/app.mjs");
  assert.equal(servedSource, source, "served script differs from checkout");
  source = servedSource;
}
source = source.replace(/^import .+;\r?$/gm, "");

async function harness() {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const nodes = new Map(), handlers = new Map(), windowHandlers = new Map(), requests = [];
  let current, clipboard = "", clipboardFails = false, blob, link, revoked = false;
  function node(id) {
    assert.ok(ids.has(id), "missing HTML element " + id);
    if (!nodes.has(id)) nodes.set(id, { textContent: "", value: "", disabled: false, hidden: false, checked: false,
      addEventListener(type, fn) { handlers.set(id + ":" + type, fn); } });
    return nodes.get(id);
  }
  const document = { hidden: false, getElementById: node, querySelector: () => ({ content: origin }),
    addEventListener() {}, body: { append() {} },
    createElement(tag) {
      assert.equal(tag, "a");
      link = { click() { this.clicked = true; }, remove() { this.removed = true; } };
      return link;
    } };
  const window = { addEventListener(type, fn) { windowHandlers.set(type, fn); } };
  const navigator = { userAgent: "synthetic", clipboard: { async writeText(text) {
    if (clipboardFails) throw Error("denied");
    clipboard = text;
  } } };
  class Diagnostics { constructor() { this.events = []; } record() {} reset() {} summary() { return { count: 0 }; } }
  class Provider {
    constructor(config) { this.config = config; this.active = false; current = this; }
    async start() { this.active = true; this.config.onStatus({ state: "listening" }); }
    async stop() { this.config.onFinal({ text: "停止末尾", continuation: true }); this.active = false; }
    async dispose() {}
  }
  const fetch = async (path, init = {}) => {
    requests.push([path, init.method || "GET"]);
    const body = path === "/api/auth/session" ? { configured: true, authenticated: true }
      : path === "/api/control/settings" ? { languageMode: "zh", captionMode: "quality" }
      : path === "/api/control/status" ? { state: "running", dependencies: {} }
      : path === "/api/auth/logout" ? {} : null;
    assert.notEqual(body, null, "unexpected request " + path);
    return { ok: true, json: async () => body };
  };
  const timer = (fn, ms) => { if (ms === 1000) { queueMicrotask(fn); return 0; } return setTimeout(fn, ms); };
  const URL = { createObjectURL(value) { blob = value; return "blob:synthetic"; },
    revokeObjectURL(value) { assert.equal(value, "blob:synthetic"); revoked = true; } };
  runInNewContext(source, { document, window, navigator, location: { origin }, fetch, AbortController,
    setTimeout: timer, clearTimeout, setInterval() {}, Blob, URL, CAPTURE_MODES: { VOICE: "voice", RAW: "raw" },
    isAndroidPlatform: () => false, CaptionDiagnostics: Diagnostics,
    EdisonLocalAsrProvider: Provider, EdisonQwen3StreamProvider: Provider });
  for (let i = 0; i < 100 && node("listen").disabled; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(node("listen").disabled, false);
  const click = id => handlers.get(id + ":click")();
  return { node, click, requests, provider: () => current, clipboard: () => clipboard,
    failClipboard: () => { clipboardFails = true; }, blob: () => blob, link: () => link,
    revoked: () => revoked, hide: () => windowHandlers.get("pagehide")() };
}

test("exports only confirmed captions, including continuations and stop flush", async () => {
  const h = await harness();
  assert.equal(h.node("download-transcript").disabled, true);
  h.click("listen");
  const p = h.provider();
  p.config.onPartial({ text: "未確認" });
  assert.equal(h.node("copy-transcript").disabled, true);
  p.config.onFinal({ text: "第一句" });
  p.config.onFinal({ text: "續句", continuation: true });
  p.config.onFinal({ text: "。", continuation: true, punctuationOnly: true });
  p.config.onFinal({ text: "第二句" });
  h.click("stop-listen");
  for (let i = 0; i < 100 && h.node("activity").textContent !== "字幕已停止。"; i++)
    await new Promise(resolve => setTimeout(resolve, 2));
  const expected = "第一句續句。\n第二句停止末尾";
  await h.click("copy-transcript");
  assert.equal(h.clipboard(), expected);
  h.click("download-transcript");
  assert.equal(await h.blob().text(), expected);
  const bytes = new Uint8Array(await h.blob().arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(h.link().clicked && h.link().removed);
  assert.match(h.link().download, /^hearlens-transcript-\d{4}-\d{2}-\d{2}\.txt$/);
  assert.ok(h.revoked());
  h.failClipboard();
  await h.click("copy-transcript");
  assert.match(h.node("transcript-message").textContent, /無法複製/);
  assert.ok(h.requests.every(([path]) => path.startsWith("/api/")));
  h.hide();
  assert.equal(h.node("download-transcript").disabled, true);
  assert.equal(h.node("captions").textContent, "");
});

test("complete export survives the display window and a subsequent start", async () => {
  const h = await harness();
  h.click("listen");
  const large = "測".repeat(61000);
  h.provider().config.onFinal({ text: large });
  h.click("stop-listen");
  for (let i = 0; i < 100 && h.node("activity").textContent !== "字幕已停止。"; i++)
    await new Promise(resolve => setTimeout(resolve, 2));
  h.click("listen");
  h.provider().config.onFinal({ text: "新句" });
  assert.ok(h.node("captions").textContent.length <= 60000);
  await h.click("copy-transcript");
  assert.equal(h.clipboard(), large + "停止末尾\n新句");
  h.hide();
  assert.equal(h.node("copy-transcript").disabled, true);
});

import { serveLegacyRemoteAsset } from "./static-assets.mjs";
test("legacy export stays behind the existing asset map and CSP", async () => {
  async function get(path) {
    const res = { status: 0, headers: {}, body: null, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
    const served = await serveLegacyRemoteAsset({ method: "GET" }, res, path, "http://127.0.0.1:18445");
    return { served, ...res };
  }
  const page = await get("/"), app = await get("/remote/app.mjs");
  assert.equal(page.status, 200); assert.equal(app.status, 200);
  assert.match(page.body.toString(), /id="download-transcript"/);
  assert.equal(app.body.toString(), sourceWithImports);
  assert.match(page.headers["content-security-policy"], /default-src .none.; script-src .self./);
  assert.equal((await get("/remote/legacy-app.mjs")).served, false);
  assert.equal((await get("/remote/../private-ui/legacy-app.mjs")).served, false);
});
