import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { EdisonLocalAsrProvider } from "./private-ui/providers/edison-local-asr.mjs";
import { CAPTURE_MODES, isAndroidPlatform } from "./private-ui/providers/capture-profile.mjs";

const entryOrigin = process.env.HEARLENS_Q8_ENTRY;
async function privateAsset(path) {
  if (entryOrigin !== "http://127.0.0.1:18445") throw Error("Unexpected test origin");
  const response = await fetch(entryOrigin + path, { headers: {
    referer: entryOrigin + "/", "sec-fetch-site": "same-origin",
  }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Private entry returned HTTP " + response.status);
  return response.text();
}
if (entryOrigin) {
  const page = await privateAsset("/");
  if (!page.includes("/remote/app.mjs") || page.includes("shared-login"))
    throw Error("The private entry is not the expected Legacy page");
}
const source = (entryOrigin ? await privateAsset("/remote/app.mjs")
  : await readFile(new URL("./private-ui/legacy-app.mjs", import.meta.url), "utf8"))
  .replace(/^import .+;\r?$/gm, "");
const origin = "http://127.0.0.1:18445";
const tick = () => new Promise(resolve => setTimeout(resolve, 2));
async function until(predicate) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail("Timed out waiting for the synthetic entry");
}
class Diagnostics {
  constructor() { this.events = []; }
  record() {}
  reset() {}
  summary() { return { count: 0, p95: 0 }; }
}

async function entry(t, { android = true, mode = "quality", real = true, texts = [], delayed = false } = {}) {
  const previous = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
  };
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const nodes = new Map(), calls = [], options = [], constraints = [];
  let processor, stopped = 0;
  function node(id) {
    if (!nodes.has(id)) {
      const listeners = new Map();
      nodes.set(id, { id, listeners, hidden: false, disabled: false, checked: false,
        textContent: "", value: "", addEventListener(type, handler) { listeners.set(type, handler); } });
    }
    return nodes.get(id);
  }
  class AudioNode { connect() {} disconnect() {} }
  class AudioContext {
    constructor() { this.sampleRate = 48000; this.state = "running"; this.destination = new AudioNode(); }
    createMediaStreamSource() { return new AudioNode(); }
    createScriptProcessor() { processor = new AudioNode(); return processor; }
    createGain() { return Object.assign(new AudioNode(), { gain: { value: 1 } }); }
    async close() { this.state = "closed"; }
  }
  const track = { kind: "audio", readyState: "live", enabled: true, stop() { stopped++; }, getSettings() { return {}; } };
  const navigator = {
    userAgent: android ? "Mozilla/5.0 (Linux; Android 14; Pixel)" : "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    platform: android ? "Linux armv8l" : "Win32",
    mediaDevices: { async getUserMedia(request) {
      constraints.push(request.audio);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } },
  };
  const window = { location: { href: origin + "/" }, AudioContext, setTimeout, clearTimeout, addEventListener() {} };
  const document = { hidden: false, getElementById: node, querySelector: () => ({ content: origin }), addEventListener() {} };
  const json = (value, headers = {}) => new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json", ...headers },
  });
  const fetch = async (url, init = {}) => {
    const path = new URL(url, origin).pathname;
    if (path === "/api/auth/session") return json({ configured: true, authenticated: true });
    if (path === "/api/control/settings") return json({ languageMode: "zh", captionMode: mode });
    if (path === "/api/control/status") return json({ state: "running", dependencies: {} });
    if (path === "/health") return json({ capabilities: { transient_transcription: { available: true, purged_before_response: true } } });
    if (path === "/api/v1/asr/status") return json({ status: "available", active_model_id: "qwen3-asr-1.7b-q8", qwen3_vllm: { state: "model_not_loaded" } });
    if (path === "/v1/audio/transcriptions") {
      if (delayed) await tick();
      const file = init.body.get("file");
      calls.push({ bytes: file.size });
      assert.ok(texts.length, "unexpected synthetic transcription request");
      const text = texts.shift();
      return json({ model: "qwen3-asr-1.7b-q8", text, duration: 1,
        segments: [{ start: 0, end: 1, text }] }, { "x-edison-transient": "true" });
    }
    throw Error("Unexpected mock route " + path);
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigator });
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetch });
  class FakeProvider {
    constructor(config) { options.push(config); this.config = config; }
    async start() { this.config.onStatus?.({ state: "listening" }); }
    async stop() {}
    async dispose() {}
  }
  class QualityProvider extends EdisonLocalAsrProvider {
    constructor(config) { options.push(config); super(config); }
  }
  runInNewContext(source, { document, window, navigator, location: { origin }, fetch,
    AbortController, setTimeout, clearTimeout, setInterval() {}, CAPTURE_MODES, isAndroidPlatform,
    CaptionDiagnostics: Diagnostics, EdisonLocalAsrProvider: real ? QualityProvider : FakeProvider,
    EdisonQwen3StreamProvider: FakeProvider });
  await until(() => !node("listen").disabled);
  node("listen").listeners.get("click")();
  await until(() => real ? Boolean(processor?.onaudioprocess) : options.length > 0);
  function emit(seconds, kind) {
    const size = 4096, rate = 48000, envelope = [0.22, 0.62, 1, 0.32, 0.78, 0.12, 0.54];
    const blocks = Math.ceil(seconds * rate / size);
    for (let block = 0; block < blocks; block++) {
      const samples = Float32Array.from({ length: size }, (_, i) => {
        const n = block * size + i;
        if (kind === "voice" || kind === "quiet-voice") return Math.sin(n * 2 * Math.PI * 220 / rate)
          * (kind === "voice" ? 0.04 : 0.0002) * envelope[Math.floor(n / 960) % envelope.length];
        if (kind === "quiet") return Math.sin(n * 2 * Math.PI * 60 / rate) * 0.0002;
        if (kind === "noise") return ((Math.imul(n + 17, 1664525) + 1013904223) >>> 0) / 4294967296 * 0.0004 - 0.0002;
        return 0;
      });
      processor.onaudioprocess({ inputBuffer: { numberOfChannels: 1, getChannelData: () => samples } });
    }
  }
  return { node, calls, options, constraints, emit, stopped: () => stopped,
    stop: async () => {
      node("stop-listen").listeners.get("click")();
      await until(() => ["字幕已停止。", "字幕已停止，可重新開始。"].includes(node("activity").textContent));
      assert.equal(node("activity").textContent, "字幕已停止。", "stop error: " + node("error").textContent + "; requests=" + calls.length);
    } };
}

test("Android Q8 keeps a short pause inside a sentence and delays only its ending", async t => {
  const h = await entry(t, { texts: ["會議討論下一項。"] });
  assert.equal(h.options[0].sentenceAware, true);
  assert.equal(h.constraints[0].echoCancellation, true);
  h.emit(0.6, "silence");
  h.emit(0.9, "voice");
  h.emit(0.52, "silence");
  assert.equal(h.calls.length, 0, "a short pause must not submit");
  h.emit(0.8, "voice");
  h.emit(0.9, "silence");
  await until(() => h.node("captions").textContent.includes("會議討論下一項"));
  assert.equal(h.node("captions").textContent, "會議討論下一項", "do not show an early period");
  assert.equal(h.calls.length, 1);
  h.emit(0.6, "silence");
  await until(() => h.node("captions").textContent === "會議討論下一項。");
  await h.stop();
  assert.equal(h.stopped(), 1);
  assert.equal(h.calls.length, 1);
});

test("silence, steady low noise and a brief burst do not submit audio", async t => {
  const h = await entry(t);
  h.emit(0.6, "silence");
  h.emit(2, "quiet");
  h.emit(2, "noise");
  h.emit(0.08, "voice");
  h.emit(1.8, "silence");
  await h.stop();
  assert.equal(h.stopped(), 1);
  assert.equal(h.calls.length, 0);
  assert.equal(h.node("captions").textContent, "");
});

test("continuous speech displays promptly across a forced split and stop flushes the tail", async t => {
  const h = await entry(t, { texts: ["第一部分。", "接著說完。"] });
  h.emit(0.6, "silence");
  h.emit(2.7, "voice");
  await until(() => h.node("captions").textContent === "第一部分");
  assert.equal(h.calls.length, 1, "continuous speech remains responsive");
  h.emit(0.4, "voice");
  await h.stop();
  assert.equal(h.node("captions").textContent, "第一部分接著說完。");
  assert.equal(h.calls.length, 2);
  assert.equal(h.stopped(), 1);
});

test("a long pause closes a sentence and a later sentence starts on a new line", async t => {
  const h = await entry(t, { texts: ["第一句。", "第二句。"] });
  h.emit(0.6, "silence"); h.emit(0.8, "voice"); h.emit(1.6, "silence");
  await until(() => h.node("captions").textContent === "第一句。");
  h.emit(0.8, "voice"); await h.stop();
  assert.equal(h.node("captions").textContent, "第一句。\n第二句。");
  assert.equal(h.calls.length, 2);
});

test("the private entry opts in only Android Q8 and preserves capture constraints", async t => {
  for (const [android, mode, expected] of [
    [true, "quality", true], [false, "quality", false], [true, "live", false], [false, "live", false],
  ]) {
    const h = await entry(t, { android, mode, real: false });
    assert.equal(h.options[0].sentenceAware, expected);
    assert.equal(h.options[0].captureMode, android ? CAPTURE_MODES.VOICE : CAPTURE_MODES.RAW);
  }
});

test("stop drains an in-flight request and a short final tail", async t => {
  const h = await entry(t, { texts: ["First part.", "continues."], delayed: true });
  h.emit(0.6, "silence");
  h.emit(2.7, "voice");
  h.emit(0.2, "voice");
  await h.stop();
  assert.equal(h.node("captions").textContent, "First part continues.");
  assert.equal(h.calls.length, 2);
  assert.equal(h.stopped(), 1);
});

test("quiet changing speech still passes the Android Q8 gate", async t => {
  const h = await entry(t, { texts: ["低音量也能顯示。"] });
  h.emit(0.6, "silence"); h.emit(0.9, "quiet-voice"); h.emit(1.6, "silence");
  await until(() => h.node("captions").textContent === "低音量也能顯示。");
  await h.stop();
  assert.equal(h.calls.length, 1);
});
